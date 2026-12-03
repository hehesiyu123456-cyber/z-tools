#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Z-tools GitHub 发布（建仓 → push → 建 Release → 传资产）

用法：
    GITHUB_TOKEN=ghp_xxx python scripts/publish_github.py
    GITHUB_TOKEN=ghp_xxx python scripts/publish_github.py --repo z-tools --private
    # 只建 Release + 传资产，不碰 git remote / 不 push（由 release.mjs 先自己 push）
    GITHUB_TOKEN=ghp_xxx python scripts/publish_github.py --tag v1.0.1 --no-push
    # 机读模式：stdout 只输出一行 JSON 摘要，人类可读日志走 stderr
    GITHUB_TOKEN=ghp_xxx python scripts/publish_github.py --tag v1.0.1 --no-push --json

只依赖 Python 标准库。Token 需要 repo 权限（classic）或 Contents+Administration 读写（fine-grained）。
Token 从环境变量读取，不落盘、不回显、不写入任何文件。

本文件同时提供可 import 的入口 `publish()`，供 `scripts/release.mjs` 调用；
旧的 `scripts/publish-github.py`（连字符文件名无法 import）保留为 shim。
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request

API = "https://api.github.com"
UPLOAD = "https://uploads.github.com"
UA = "ztools-publisher/1.0"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_ASSETS = os.path.join(ROOT, "release", "github")
DEFAULT_TAG = "v1.0.0"
DEFAULT_REPO = "z-tools"
DEFAULT_DESC = "GLM Coding Plan 套餐额度与本机用量桌面客户端（本机代理计量 / 我的与对方用量拆分 / 双更新源）"

# --json 模式下人类可读日志改走 stderr，stdout 只留一行 JSON
_LOG = sys.stderr if "--json" in sys.argv else sys.stdout


def set_json_mode(enabled: bool):
    """切换日志输出流：JSON 模式下人类可读日志走 stderr，保证 stdout 只有一行 JSON"""
    global _LOG
    _LOG = sys.stderr if enabled else sys.stdout


def log(msg: str = ""):
    print(msg, file=_LOG, flush=True)


def die(msg: str, code: int = 1):
    print("✗ " + msg, file=_LOG, flush=True)
    sys.exit(code)


def version_from_tag(tag: str) -> str:
    """v1.2.3 → 1.2.3；不带 v 也照原样返回"""
    return tag[1:] if tag[:1] in ("v", "V") else tag


def api(method: str, path: str, token: str, body: dict | None = None, base: str = API):
    url = base + path
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Authorization", "Bearer " + token)
    req.add_header("Accept", "application/vnd.github+json")
    req.add_header("X-GitHub-Api-Version", "2022-11-28")
    req.add_header("User-Agent", UA)
    if data is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw.strip() else {})
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            payload = json.loads(raw)
        except Exception:
            payload = {"raw": raw.decode("utf-8", "replace")[:400]}
        return e.code, payload


def upload_asset(upload_url: str, token: str, local: str, name: str):
    """流式上传单个 Release 资产，返回 (status, payload)"""
    size = os.path.getsize(local)
    url = upload_url.split("{")[0] + "?name=" + urllib.parse.quote(name)
    with open(local, "rb") as fp:
        req = urllib.request.Request(url, data=fp, method="POST")
        req.add_header("Authorization", "Bearer " + token)
        req.add_header("Content-Type", "application/octet-stream")
        req.add_header("Content-Length", str(size))
        req.add_header("User-Agent", UA)
        try:
            with urllib.request.urlopen(req, timeout=1800) as r:
                return r.status, json.loads(r.read() or b"{}")
        except urllib.error.HTTPError as e:
            raw = e.read()
            try:
                return e.code, json.loads(raw)
            except Exception:
                return e.code, {"raw": raw.decode("utf-8", "replace")[:400]}


def git(*args: str, env_extra: dict | None = None) -> str:
    env = dict(os.environ)
    env["GIT_TERMINAL_PROMPT"] = "0"
    if env_extra:
        env.update(env_extra)
    p = subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True, env=env)
    if p.returncode != 0:
        raise RuntimeError("git %s 失败:\n%s" % (" ".join(args), (p.stderr or p.stdout).strip()))
    return p.stdout.strip()


def default_notes(version: str, repo_full_name: str) -> str:
    """默认 Release 正文（仅把版本号与仓库名参数化）。

    措辞约定：只说软件做什么，不使用账号如何分配类的表述；
    更新源已内置，安装说明里不再要求用户填写任何地址。
    """
    return (
        "## Z-tools %s\n\n"
        "GLM Coding Plan 套餐额度与本机用量桌面客户端。\n\n"
        "### 安装\n"
        "1. 下载 `Z-tools-Setup-%s.exe`，双击安装（Windows 10 及以上）\n"
        "2. 首次运行如遇 SmartScreen 提示：更多信息 → 仍要运行\n"
        "3. 打开软件，填入号主给的 K\n"
        "4. 主界面「客户端接入」里选你用的工具，点「一键接入」\n\n"
        "### 自动更新\n"
        "更新源已内置（GitHub + 自建双源），点标题栏「检查更新」即可，无需填写任何地址。\n\n"
        "仓库：https://github.com/%s\n" % (version, version, repo_full_name)
    )


def publish(
    token: str,
    repo: str | None = None,
    desc: str = DEFAULT_DESC,
    private: bool = False,
    tag: str = DEFAULT_TAG,
    assets_dir: str | None = None,
    push: bool = True,
    notes: str | None = None,
    skip_assets: bool = False,
) -> dict:
    """建仓 → push → 建 Release → 传资产，返回结构化摘要。

    Args:
        token: GitHub token（调用方负责从环境变量取，本函数不回显）
        repo: 仓库名，默认 z-tools
        desc: 新建仓库时的描述
        private: 是否建私有仓库
        tag: Release tag，如 v1.0.1
        assets_dir: 资产目录，默认 release/github
        push: 是否配置 remote 并 push（False 时只建 Release 传资产）
        notes: Release 正文，None 时用默认模板
        skip_assets: 只建仓 + push，不发 Release 也不传资产（对应 --skip-assets）

    Returns:
        dict: {repo_url, release_url, update_source, uploaded, skipped}
    """
    token = (token or "").strip()
    if not token:
        raise RuntimeError("未提供 GitHub token")
    repo = repo or DEFAULT_REPO
    version = version_from_tag(tag)
    assets = os.path.abspath(assets_dir or DEFAULT_ASSETS)
    uploaded: list[str] = []
    skipped: list[str] = []

    # ---------- 1. 身份 ----------
    st, me = api("GET", "/user", token)
    if st != 200:
        raise RuntimeError("Token 无效或无权限（HTTP %s）：%s" % (st, me.get("message")))
    login = me["login"]
    log("==> 已认证：%s" % login)

    # ---------- 2. 建仓库 ----------
    st, repo_info = api("GET", "/repos/%s/%s" % (login, repo), token)
    if st == 200:
        log("==> 仓库已存在：%s" % repo_info["html_url"])
    elif st == 404:
        log("==> 创建仓库 %s/%s（%s）" % (login, repo, "私有" if private else "公开"))
        st, repo_info = api("POST", "/user/repos", token, {
            "name": repo,
            "description": desc,
            "private": bool(private),
            "has_issues": True,
            "has_wiki": False,
            "auto_init": False,
        })
        if st not in (200, 201):
            raise RuntimeError("建仓失败（HTTP %s）：%s" % (st, repo_info.get("message") or repo_info))
        log("    完成：%s" % repo_info["html_url"])
    else:
        raise RuntimeError("查询仓库失败（HTTP %s）：%s" % (st, repo_info.get("message")))

    repo_url = repo_info["html_url"]
    full_name = "%s/%s" % (login, repo)
    update_source = "%s/releases/latest/download/" % repo_url

    # ---------- 3. push（--no-push 时跳过） ----------
    if push:
        clone_url = "https://x-access-token:%s@github.com/%s.git" % (token, full_name)
        safe_url = "https://github.com/%s.git" % full_name
        branch = git("rev-parse", "--abbrev-ref", "HEAD")
        if branch != "main":
            git("branch", "-M", "main")
            branch = "main"
        remotes = git("remote").split()
        if "origin" in remotes:
            git("remote", "set-url", "origin", clone_url)
        else:
            git("remote", "add", "origin", clone_url)
        log("==> 推送 %s → %s" % (branch, safe_url))
        git("push", "-u", "origin", branch, "--force")
        # 把 remote 还原成不含 token 的地址，避免明文留在 .git/config
        git("remote", "set-url", "origin", safe_url)
        log("    完成（remote 已还原为无凭据地址）")
    else:
        log("==> 跳过 git push（--no-push）")

    # ---------- 4. Release ----------
    if skip_assets:
        log("==> 跳过 Release（--skip-assets）")
        return {
            "repo_url": repo_url,
            "release_url": "",
            "update_source": update_source,
            "uploaded": [],
            "skipped": [],
        }

    st, rel = api("GET", "/repos/%s/releases/tags/%s" % (full_name, tag), token)
    if st == 200:
        log("==> Release %s 已存在，复用" % tag)
        if notes is not None:
            log("    注意：Release 已存在，--notes-file 内容不会覆盖已有正文")
    else:
        log("==> 创建 Release %s" % tag)
        body = notes if notes is not None else default_notes(version, full_name)
        st, rel = api("POST", "/repos/%s/releases" % full_name, token, {
            "tag_name": tag,
            "name": "Z-tools %s" % version,
            "body": body,
            "draft": False,
            "prerelease": False,
        })
        if st not in (200, 201):
            raise RuntimeError("建 Release 失败（HTTP %s）：%s" % (st, rel.get("message") or rel))
        log("    %s" % rel["html_url"])

    release_url = "%s/releases/tag/%s" % (repo_url, tag)

    # ---------- 5. 上传资产 ----------
    if not os.path.isdir(assets):
        log("!! 资产目录不存在，跳过上传：%s" % assets)
    else:
        existing = {a["name"] for a in rel.get("assets", [])}
        upload_url = rel["upload_url"]
        for name in sorted(os.listdir(assets)):
            local = os.path.join(assets, name)
            if not os.path.isfile(local):
                continue
            size_mb = os.path.getsize(local) / 1048576
            if name in existing:
                log("    跳过已存在：%s" % name)
                skipped.append(name)
                continue
            log("    上传 %-32s %6.1f MB ..." % (name, size_mb))
            st, res = upload_asset(upload_url, token, local, name)
            if st in (200, 201):
                log("        OK")
                uploaded.append(name)
            else:
                raise RuntimeError("上传 %s 失败（HTTP %s）%s" % (name, st, res.get("message") or res))

    # ---------- 6. 结果 ----------
    log("\n" + "=" * 60)
    log("仓库      : %s" % repo_url)
    log("Release   : %s" % release_url)
    log("更新源填  : %s" % update_source)
    log("=" * 60)

    return {
        "repo_url": repo_url,
        "release_url": release_url,
        "update_source": update_source,
        "uploaded": uploaded,
        "skipped": skipped,
    }


def main(argv: list[str] | None = None):
    ap = argparse.ArgumentParser(
        description="Z-tools GitHub 发布：建仓 → push → 建 Release → 传资产",
    )
    ap.add_argument("--repo", default=DEFAULT_REPO, help="仓库名，默认 z-tools")
    ap.add_argument("--desc", default=DEFAULT_DESC, help="新建仓库时的描述")
    ap.add_argument("--private", action="store_true", help="建私有仓库（默认公开）")
    ap.add_argument("--tag", default=DEFAULT_TAG, help="Release tag，如 v1.0.1（默认 v1.0.0）")
    ap.add_argument("--skip-assets", action="store_true", help="只建仓+push，不发 Release")
    ap.add_argument("--no-push", action="store_true", help="跳过 git remote 配置与 push，只建 Release 传资产")
    ap.add_argument("--notes-file", metavar="PATH", default=None, help="Release 正文用该文件内容（默认内置模板）")
    ap.add_argument("--assets-dir", metavar="PATH", default=None, help="资产目录，默认 release/github")
    ap.add_argument("--json", action="store_true", help="stdout 只输出一行 JSON 摘要（人类可读日志走 stderr）")
    args = ap.parse_args(argv)
    set_json_mode(args.json)

    token = (os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN") or "").strip()
    if not token:
        die("未设置 GITHUB_TOKEN。\n"
            "  Windows:  set GITHUB_TOKEN=ghp_xxx\n"
            "  Linux:    export GITHUB_TOKEN=ghp_xxx\n"
            "  生成地址: https://github.com/settings/tokens  （勾选 repo）")

    notes = None
    if args.notes_file:
        try:
            with open(args.notes_file, "r", encoding="utf-8") as fp:
                notes = fp.read()
        except OSError as exc:
            die("读取 --notes-file 失败：%s" % exc)

    try:
        result = publish(
            token=token,
            repo=args.repo,
            desc=args.desc,
            private=args.private,
            tag=args.tag,
            assets_dir=args.assets_dir,
            push=not args.no_push,
            notes=notes,
            skip_assets=args.skip_assets,
        )
    except RuntimeError as exc:
        die(str(exc))

    if args.skip_assets:
        log("\n完成（--skip-assets 未发 Release）。仓库：%s" % result["repo_url"])

    if args.json:
        sys.stdout.write(json.dumps(result, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
