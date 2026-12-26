// 情境接話的錄音（語言模型改版 docs/plans/lm-revamp.md D「錄音與播放」）
// 沿用語言模型練習的三道麥克風保護；收音確認逾時走 PR #70 方案 B（不沿用再取樣 500ms，盤點 I-1）
import type { MicSession, MicLiveDetail } from './micSession';
import { waitForMicLive, micSampler, markMicConfirmed, isMicConfirmed, micConfirmEpoch, markMicConfirmedIf, formatMicLiveDetail } from './micSession';
import { shouldStopForSilence } from './silenceDetection';
import { shouldContinueOnMicTimeout, SILENT_VOICED_MS } from './autoShadowing';
import { getSupportedMimeType } from './mediaRecorder';
import type { ListenResult } from './sceneGame';

/** 最長錄音時間（環境一直有聲音也不會卡住） */
export const SCENE_MAX_RECORD_MS = 30_000;
const VOICE_LEVEL = 20;

export function createSceneRecorder(mic: MicSession) {
  let active: { cancel: () => void; stop: () => void } | null = null;

  const listen = (req: { speechEndedAt: number; preSpeechMs: number; startedByTap: boolean }): Promise<ListenResult> => {
    active?.cancel();
    return new Promise<ListenResult>((resolve) => {
      let settled = false;
      let raf = 0;
      let maxTimer = 0;
      let recorder: MediaRecorder | null = null;
      let cleanupTrack: () => void = () => {};
      const finish = (r: ListenResult) => {
        if (settled) return;
        settled = true;
        if (raf) cancelAnimationFrame(raf);
        if (maxTimer) window.clearTimeout(maxTimer);
        cleanupTrack();
        if (recorder) {
          recorder.onstop = null;
          recorder.onerror = null;
          if (recorder.state === 'recording') { try { recorder.stop(); } catch { /* 已停止 */ } }
        }
        if (active === handle) active = null;
        resolve(r);
      };
      const handle = {
        cancel: () => finish({ kind: 'cancelled' }),
        stop: () => { if (recorder && recorder.state === 'recording') recorder.stop(); },
      };
      active = handle;

      (async () => {
        mic.resume();
        const h = await mic.acquire();
        mic.resume();
        if (settled) return;
        // 麥克風被系統暫停（AudioContext 不是 running）：最多等 1 秒恢復
        if (h.ctx.state !== 'running') {
          await Promise.race([h.ctx.resume().catch(() => {}), new Promise(r => setTimeout(r, 1000))]);
          if (settled) return;
          if ((h.ctx.state as string) !== 'running') { finish({ kind: 'micFailed' }); return; }
        }
        const mimeType = getSupportedMimeType();
        const rec = new MediaRecorder(h.stream, mimeType ? { mimeType } : undefined);
        recorder = rec;
        const chunks: Blob[] = [];
        rec.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
        const track = h.stream.getAudioTracks()[0];
        const onLost = () => finish({ kind: 'micFailed' });
        track?.addEventListener('ended', onLost);
        track?.addEventListener('mute', onLost);
        rec.onerror = onLost;
        cleanupTrack = () => { track?.removeEventListener('ended', onLost); track?.removeEventListener('mute', onLost); };
        const epoch = micConfirmEpoch(h);
        let voicedMs = 0;
        let heard = false;
        let silentSince: number | null = null;
        let lastFrame = 0;
        rec.onstop = () => {
          if (settled) return;
          if (track && (track.readyState === 'ended' || track.muted)) { onLost(); return; }
          if (voicedMs < SILENT_VOICED_MS) { finish({ kind: 'silent' }); return; }
          markMicConfirmedIf(h, epoch);
          finish({ kind: 'audio', blob: new Blob(chunks, { type: rec.mimeType || 'audio/webm' }) });
        };
        rec.start();
        const box: { d?: MicLiveDetail } = {};
        const live = await waitForMicLive({ sample: micSampler(h), isCancelled: () => settled, onDetail: (d) => { box.d = d; } });
        if (settled || live === 'cancelled') return;
        if (live === 'live') markMicConfirmed(h);
        if (live === 'timeout') {
          const reason = box.d?.reason;
          if (box.d) console.log(`[情境接話] 收音確認逾時：${formatMicLiveDetail(box.d)}`);
          // 方案 B：只有「安靜」且（這支麥克風確認過收音，或這次是點擊開始）才照常錄音（PR #70）
          if (!shouldContinueOnMicTimeout({ reason, handleConfirmed: isMicConfirmed(h), startedByTap: req.startedByTap })) {
            finish({ kind: 'micFailed' });
            return;
          }
        }
        maxTimer = window.setTimeout(() => { if (rec.state === 'recording') rec.stop(); }, SCENE_MAX_RECORD_MS);
        const data = new Uint8Array(h.analyser.frequencyBinCount);
        const tick = () => {
          if (settled) return;
          if (h.ctx.state !== 'running') { onLost(); return; }
          h.analyser.getByteFrequencyData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i++) sum += data[i];
          const avg = sum / data.length;
          const t = performance.now();
          const frameMs = lastFrame ? Math.min(100, t - lastFrame) : 0;
          lastFrame = t;
          const now = Date.now();
          if (avg >= VOICE_LEVEL) {
            voicedMs += frameMs;
            heard = true;
            silentSince = null;
          } else if (silentSince === null) {
            silentSince = now;
          }
          // 開口時限自對方語音結束起算（8 秒）；開口後安靜 2.5 秒視為講完
          if (shouldStopForSilence({ now, startedAt: req.speechEndedAt, heardSpeech: heard, silentSince, preSpeechMs: req.preSpeechMs })) {
            if (rec.state === 'recording') rec.stop();
            return;
          }
          raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
      })().catch((err: any) => finish({ kind: 'micFailed', denied: err?.name === 'NotAllowedError' || err?.name === 'SecurityError' }));
    });
  };

  return {
    listen,
    cancel: () => active?.cancel(),
    /** 按「說完了」：提早結束這次錄音（照常送出） */
    stopNow: () => active?.stop(),
  };
}
