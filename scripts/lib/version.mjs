/**
 * 语义化版本纯函数工具（无 IO、无副作用）
 *
 * 只支持发版脚本真正用得到的 `X.Y.Z` 三数字形式：
 * 不带预发布后缀、不带 build 元数据，避免把 `1.0.0-beta.1` 这类版本
 * 误判成可发布版本。需要比较预发布版本时请用客户端里的
 * `dist-main/shared/updateSources.js`（它服务的是「检查更新」场景）。
 */

/** 版本号严格格式：允许 1~3 个数字段？不——必须是三段，且不允许前导零之外的杂质 */
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;

/**
 * 解析 `X.Y.Z` 形式的版本号。
 *
 * 允许首尾空白与 `v`/`V` 前缀（git tag 习惯写法），其余一律视为非法。
 *
 * @param {string} value 待解析的版本号
 * @returns {{major: number, minor: number, patch: number}}
 * @throws {Error} 入参不是字符串或格式不合法时抛出
 */
export function parseSemver(value) {
  if (typeof value !== 'string') {
    throw new Error(`版本号必须是字符串，收到 ${typeof value}`);
  }
  const trimmed = value.trim().replace(/^[vV]/, '');
  const matched = SEMVER_RE.exec(trimmed);
  if (!matched) {
    throw new Error(`版本号格式非法：${JSON.stringify(value)}（应形如 1.2.3）`);
  }
  const parts = matched.slice(1, 4).map((item) => Number(item));
  const [major, minor, patch] = parts;
  for (const part of parts) {
    if (!Number.isSafeInteger(part) || part < 0) {
      throw new Error(`版本号数值非法：${JSON.stringify(value)}`);
    }
  }
  return { major, minor, patch };
}

/**
 * 按升位类型计算下一个版本号。
 *
 * - `patch`：1.0.0 → 1.0.1
 * - `minor`：1.0.9 → 1.1.0
 * - `major`：1.9.9 → 2.0.0
 *
 * @param {string} current 当前版本号（`X.Y.Z`，允许 `v` 前缀）
 * @param {'patch'|'minor'|'major'} kind 升位类型
 * @returns {string} 新的 `X.Y.Z` 字符串
 * @throws {Error} 当前版本非法或升位类型非法时抛出
 */
export function nextVersion(current, kind) {
  const { major, minor, patch } = parseSemver(current);
  if (kind === 'patch') {
    return `${major}.${minor}.${patch + 1}`;
  }
  if (kind === 'minor') {
    return `${major}.${minor + 1}.0`;
  }
  if (kind === 'major') {
    return `${major + 1}.0.0`;
  }
  throw new Error(`不支持的升位类型：${JSON.stringify(kind)}（只支持 patch / minor / major）`);
}

/**
 * 按数值逐段比较两个版本号（不是字符串比较）。
 *
 * @param {string} a 左值
 * @param {string} b 右值
 * @returns {number} a<b 返回负数，相等返回 0，a>b 返回正数
 * @throws {Error} 任一版本号非法时抛出
 */
export function compareVersion(a, b) {
  const left = parseSemver(a);
  const right = parseSemver(b);
  const leftParts = [left.major, left.minor, left.patch];
  const rightParts = [right.major, right.minor, right.patch];
  for (let i = 0; i < leftParts.length; i += 1) {
    if (leftParts[i] !== rightParts[i]) {
      return leftParts[i] - rightParts[i];
    }
  }
  return 0;
}
