"use client";

import { memo } from "react";
import type { MediaType } from "../../lib/tracker-types";

export const CollectionSummary = memo(function CollectionSummary({ beijingTime, activeCollectionTotal, activeMediaCounts, activeDeviceCount, totalInvestment }: { beijingTime: string; activeCollectionTotal: number; activeMediaCounts: Record<MediaType, number>; activeDeviceCount: number; totalInvestment: number }) {
  return <section className="overview collection-overview"><div className="overview-copy"><p>{beijingTime}</p><h1>月下藏宝</h1><span>把正在相遇的故事，与已经珍藏的时光放在一起。</span></div><div className="collection-summary" aria-label={`在追/在玩 ${activeCollectionTotal} 部，收藏音乐 ${activeMediaCounts.music} 首，收藏画廊 ${activeMediaCounts.visual} 项，收藏视频 ${activeMediaCounts.video} 项，在役设备 ${activeDeviceCount} 件`}><div className="current-summary"><small>在追 · 在玩</small><p><b>{activeCollectionTotal}</b><em>部</em></p><span>动画 {activeMediaCounts.anime} · 电影 {activeMediaCounts.movie} · 电视剧 {activeMediaCounts.tv} · 游戏 {activeMediaCounts.game} · 书籍 {activeMediaCounts.light_novel} · 漫画 {activeMediaCounts.manga}</span></div><i aria-hidden="true" /><div className="music-summary"><p><span>音乐</span><b>{activeMediaCounts.music}</b><em>首</em></p><p><span>画廊</span><b>{activeMediaCounts.visual}</b><em>项</em></p><p><span>视频</span><b>{activeMediaCounts.video}</b><em>项</em></p></div><i aria-hidden="true" /><div className="device-summary"><small>在役设备</small><p><b>{activeDeviceCount}</b><em>件</em></p><span>总投入 ¥{totalInvestment.toLocaleString("zh-CN")}</span></div></div></section>;
});
