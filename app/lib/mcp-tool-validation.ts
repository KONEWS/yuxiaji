export type JsonObject = Record<string, unknown>;
export type InputSchema = {
  type: "object";
  properties: Record<string, FieldSchema>;
  required?: string[];
  additionalProperties: false;
};
export type FieldSchema = {
  type:
    | "string"
    | "integer"
    | "number"
    | "boolean"
    | "array"
    | "object"
    | ("string" | "integer" | "number" | "null")[];
  description?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  enum?: readonly (string | number)[];
  pattern?: string;
  maxItems?: number;
  items?: FieldSchema;
  properties?: Record<string, FieldSchema>;
  required?: string[];
  additionalProperties?: false;
  format?: "date" | "uri" | "asset-uri";
};

export class ToolFailure extends Error {
  readonly code: string;
  readonly status?: number;
  readonly data?: JsonObject;
  constructor(code: string, message: string, status?: number, data?: JsonObject) {
    super(message);
    this.code = code;
    this.status = status;
    this.data = data;
  }
}
export function isObject(value: unknown): value is JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
export function invalid(field: string, reason: string): never {
  throw new ToolFailure("invalid_arguments", `${field}: ${reason}`, 400);
}
function validateUrl(value: string, field: string, asset: boolean) {
  if (!value) return;
  // Only existing application asset endpoints are accepted as relative refs.
  if (asset && /^\/api\/(?:media-assets|device-assets)\?v=[a-zA-Z0-9._%/-]+$/.test(value)) return;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return invalid(field, "必须是有效的 HTTP/HTTPS 地址或已有站内图片地址");
  }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
    invalid(field, "仅允许 HTTP/HTTPS 地址，且不能嵌入用户名或密码");
  }
}
function validateField(value: unknown, field: FieldSchema, name: string): unknown {
  const types: string[] = Array.isArray(field.type) ? field.type : [field.type];
  if (value === null) {
    if (types.includes("null")) return null;
    return invalid(name, "不允许 null");
  }
  if (types.includes("object")) {
    return validateObject(
      value,
      {
        type: "object",
        properties: field.properties || {},
        required: field.required,
        additionalProperties: false,
      },
      name,
    );
  }
  if (types.includes("array")) {
    if (!Array.isArray(value) || value.length > (field.maxItems ?? 0)) invalid(name, "必须是限定长度的数组");
    return value.map((item, index) => validateField(item, field.items!, `${name}[${index}]`));
  }
  if (types.includes("boolean")) {
    if (typeof value !== "boolean") invalid(name, "必须是布尔值");
    return value;
  }
  if (types.includes("integer") || types.includes("number")) {
    if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      (types.includes("integer") && !Number.isSafeInteger(value))
    )
      invalid(name, "必须是有效数字，整数不能使用字符串代替");
    if (
      (field.minimum !== undefined && value < field.minimum) ||
      (field.maximum !== undefined && value > field.maximum)
    )
      invalid(name, "数字超出允许范围");
    return value;
  }
  if (typeof value !== "string") invalid(name, "必须是字符串");
  const normalized = value.trim();
  if (
    normalized.length < (field.minLength ?? 0) ||
    normalized.length > (field.maxLength ?? Number.MAX_SAFE_INTEGER)
  )
    invalid(name, "字符串长度超出允许范围");
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(normalized)) invalid(name, "不能包含控制字符");
  if (field.enum && !field.enum.includes(normalized)) invalid(name, "值不在允许列表中");
  // Duration permits an explicit empty string to clear a previous duration.
  if (
    field.pattern &&
    !(name.endsWith(".duration") && normalized === "") &&
    !new RegExp(field.pattern).test(normalized)
  )
    invalid(name, "格式不符合要求");
  if (field.format === "date") {
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(normalized) ||
      !Number.isFinite(Date.parse(normalized)) ||
      new Date(normalized).toISOString().slice(0, 10) !== normalized
    )
      invalid(name, "必须是有效的 YYYY-MM-DD 日期");
  }
  if (field.format === "uri" || field.format === "asset-uri")
    validateUrl(normalized, name, field.format === "asset-uri");
  return normalized;
}
export function validateObject(value: unknown, inputSchema: InputSchema, name = "arguments"): JsonObject {
  if (!isObject(value)) invalid(name, "必须是 JSON 对象");
  const output: JsonObject = {};
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(inputSchema.properties, key)) invalid(name, "包含不支持的字段");
    output[key] = validateField(value[key], inputSchema.properties[key], `${name}.${key}`);
  }
  for (const key of inputSchema.required || []) {
    if (!Object.hasOwn(output, key)) invalid(`${name}.${key}`, "缺少必填字段");
  }
  return output;
}

export function record(value: unknown): JsonObject | null {
  return isObject(value) ? value : null;
}
export function positiveId(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}
export function records(value: unknown): JsonObject[] {
  return Array.isArray(value) ? value.filter(isObject) : [];
}
