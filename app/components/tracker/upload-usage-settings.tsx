"use client";

import { useEffect, useState } from "react";
import { loadUploadUsage } from "../../lib/client/uploads";
import type { UploadUsage } from "../../lib/upload-usage";
import { SettingsFrame, type SettingsNavigation } from "./settings-frame";
import { ActionButton } from "./ui";

const names = { nova: "Nova", hikari: "Hikari", codex: "Codex", chatgpt: "MCP 音乐封面" };

function size(bytes: number) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let index = 0;
  while (bytes >= 1024 && index < units.length - 1) {
    bytes /= 1024;
    index++;
  }
  return Math.floor(bytes * 100) / 100 + " " + units[index];
}

function Summary({ usage }: { usage: UploadUsage }) {
  const [year, month] = usage.month.split("-");
  return <>
    <div className="upload-usage-summary">
      <span>{year} 年 {Number(month)} 月新增 · 北京时间</span>
      <strong>{usage.total.count.toLocaleString("zh-CN")} 张 · {size(usage.total.bytes)}</strong>
      <dl>
        {usage.byAgent.map(row => <div key={row.agent}>
          <dt>{names[row.agent]}</dt>
          <dd>{row.count.toLocaleString("zh-CN")} 张 · {size(row.bytes)}</dd>
          <dd className="upload-breakdown">展示图 {size(row.displayBytes)} · 预览图 {size(row.previewBytes)}</dd>
          {(row.countWarning || row.bytesWarning) && <dd role="status">
            {row.countWarning && row.bytesWarning ? "张数和用量" : row.countWarning ? "张数" : "用量"}已达到提醒值
          </dd>}
        </div>)}
      </dl>
    </div>
    <p>每个身份每月达到 {usage.thresholds.count.toLocaleString("zh-CN")} 张或 {size(usage.thresholds.bytes)} 时，仅在此页提醒，仍可上传。</p>
    <p>从统计启用起，只计已确认新增的画廊图和 MCP 音乐封面。预览图只计大小。复用、修复、备份恢复和网盘原图不计，删除后不扣减。这里的用量不代表当前存储占用或账单。</p>
  </>;
}

export default function UploadUsageSettings(navigation: SettingsNavigation) {
  const [attempt, setAttempt] = useState(0);
  const [usage, setUsage] = useState<UploadUsage | null>();
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const timeout = window.setTimeout(() => controller.abort(), 12000);
    void loadUploadUsage(controller.signal).then(
      result => { if (active) setUsage(result); },
      () => { if (active) setUsage(null); },
    ).finally(() => clearTimeout(timeout));
    return () => {
      active = false;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [attempt]);

  return <SettingsFrame {...navigation} page="uploads">
    <section className="upload-usage" aria-label="本月上传统计">
      {usage === undefined ? <p role="status">正在读取上传统计…</p>
        : usage === null ? <p role="alert">暂时无法读取上传统计，请稍后重试。</p>
        : <Summary usage={usage} />}
      <ActionButton disabled={usage === undefined} onClick={() => {
        setUsage(undefined);
        setAttempt(value => value + 1);
      }}>{usage === null ? "重试" : "刷新统计"}</ActionButton>
    </section>
  </SettingsFrame>;
}
