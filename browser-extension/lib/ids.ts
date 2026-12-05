// 请求里的编号：扩展后台与本机服务按同一形状检查。路由路径与存储文件名按同样的形状各自匹配。

/** 项目编号：64 位小写十六进制。 */
export const isProjectId = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

/** 提示词版本、生图记录与批次的编号：36 位小写十六进制与连字符，旧记录也是这一形状。 */
export const isTaskId = (value: unknown): value is string => typeof value === "string" && /^[\da-f-]{36}$/.test(value);

/** 批量请求编号：调用方生成的幂等键，1–100 个字母、数字、下划线或连字符。 */
export const isRequestId = (value: unknown): value is string => typeof value === "string" && /^[\w-]{1,100}$/.test(value);

/** 图片资产：内容 SHA-256 与扩展名，例如主体列表里的一张主体图。 */
export const isImageAsset = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}\.(png|jpeg|webp)$/.test(value);
