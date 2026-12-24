import type { MediaStorageLink } from "../../lib/client/media";

export const STORAGE_PROVIDERS = [
  ["mega", "MEGA"],
  ["google drive", "Google Drive"],
  ["onedrive", "OneDrive"],
  ["dropbox", "Dropbox"],
  ["baidu", "百度网盘"],
  ["aliyun", "阿里云盘"],
  ["quark", "夸克网盘"],
  ["115", "115"],
  ["webdav", "WebDAV"],
  ["s3", "S3 / R2"],
  ["nas", "NAS"],
  ["local", "本地文件"],
  ["other", "其他"],
] as const;

export function storageProviderLabel(provider: string) {
  return STORAGE_PROVIDERS.find(([id]) => id === provider)?.[1] || provider;
}

export function webLink(input?: string) {
  if (!input) return;
  try {
    const url = new URL(input);
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) return url;
  } catch {
    // Older entries may contain a description or local path.
  }
}

const states = { linked: "已关联", verified: "已验证", uncertain: "待核对", failed: "验证失败" };

export function StorageSummary({ links = [] }: { links?: MediaStorageLink[] }) {
  const main = links.find(link => link.isPrimary) || links[0];
  if (!main) return <span className="reader-empty">未关联</span>;
  const name = (link: MediaStorageLink) => [storageProviderLabel(link.provider), states[link.state || "linked"]].join(" · ");
  return (
    <details className="reader-storage">
      <summary>{name(main)}{links.length > 1 && ` · 共 ${links.length} 处`}</summary>
      {links.map(link => {
        const url = webLink(link.url);
        return <div key={link.id || `${link.provider}-${link.path}-${link.url}`}>
          <b>{link.isPrimary && "主存储 · "}{name(link)}</b>
          {link.label && <span>{link.label}</span>}
          {link.path && <span>{link.path}</span>}
          {url && <a href={url.href} target="_blank" rel="noreferrer">打开存储位置 ↗</a>}
          {link.note && <span>{link.note}</span>}
        </div>;
      })}
    </details>
  );
}
