import React, { useState, useEffect } from 'react';
import LanguageModelListView from './LanguageModelListView';
import LanguageModelDetailView from './LanguageModelDetailView';
import TodayReviewView from './TodayReviewView';
import SceneDialogueView from './SceneDialogueView';
import SegmentedControl from './ui/SegmentedControl';
import PageEnter from './ui/PageEnter';

export interface PatternFilterState {
    search: string;
    category: 'all' | 'structural' | 'phrase' | 'collocation' | 'proverb';
    primaryCategory: string;
    situationTag: string | null;
}

const TAB_OPTIONS = [
    { value: 'review', label: '今日複習' },
    { value: 'dialogue', label: '情境接話' },
    { value: 'library', label: '句型庫' },
] as const;

const defaultFilters: PatternFilterState = {
    search: '',
    category: 'all',
    primaryCategory: 'all',
    situationTag: null
};

export default function LanguageModelMode() {
    const [currentView, setCurrentView] = useState<'list' | 'detail'>('list');
    const [activeTab, setActiveTab] = useState<'review' | 'dialogue' | 'library'>('review');
    const [selectedPatternId, setSelectedPatternId] = useState<string | null>(null);
    // 分頁第一次出現時由 App 的轉場負責；之後在分頁內換畫面才播自己的轉場
    const [viewMounted, setViewMounted] = useState(false);
    useEffect(() => { setViewMounted(true); }, []);
    const [filters, setFilters] = useState<PatternFilterState>(defaultFilters);

    const tabs = (
        <SegmentedControl
            label="語言模型"
            options={TAB_OPTIONS}
            value={activeTab}
            onChange={setActiveTab}
            className="w-full sm:w-auto sm:min-w-[240px]"
        />
    );

    if (currentView === 'detail' && selectedPatternId) {
        return (
            <PageEnter animate={viewMounted} key={`detail-${selectedPatternId}`}>
                <LanguageModelDetailView
                    patternId={selectedPatternId}
                    onBack={() => setCurrentView('list')}
                />
            </PageEnter>
        );
    }

    if (activeTab === 'dialogue') {
        return <PageEnter animate={viewMounted} key="dialogue"><SceneDialogueView tabs={tabs} /></PageEnter>;
    }

    if (activeTab === 'review') {
        return <PageEnter animate={viewMounted} key="review"><TodayReviewView tabs={tabs} onStartDialogue={() => setActiveTab('dialogue')} onOpenPattern={(id) => { setSelectedPatternId(id); setCurrentView('detail'); }} /></PageEnter>;
    }

    return (
        <PageEnter animate={viewMounted} key="library">
        <LanguageModelListView
            tabs={tabs}
            onPatternClick={(id) => {
                setSelectedPatternId(id);
                setCurrentView('detail');
            }}
            filters={filters}
            onFiltersChange={setFilters}
        />
        </PageEnter>
    );
}
