/** Worker 环境未设置时默认启用备份，可通过环境配置关闭组件。 */
export function isBackupComponentEnabledValue(value: unknown): boolean {
  if (value === undefined || value === null || value === "") return true;
  return !["0", "false", "off"].includes(String(value).toLowerCase());
}
