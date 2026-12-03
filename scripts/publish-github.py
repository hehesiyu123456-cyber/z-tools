#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Z-tools GitHub 一键发布（建仓 → push → 建 Release → 传资产）

用法：
    GITHUB_TOKEN=ghp_xxx python scripts/publish-github.py
    GITHUB_TOKEN=ghp_xxx python scripts/publish-github.py --repo z-tools --private

只依赖 Python 标准库。Token 需要 repo 权限（classic）或 Contents+Administration 读写（fine-grained）。
Token 从环境变量读取，不落盘、不回显。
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
ASSETS = os.path.join(ROOT, "release", "github")
TAG = "v1.0.0"
VERSION = "1.0.0"


def die(msg: str, code: int = 1):
    print("✗ " + msg)
    sys.exit(code)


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
    req = urllib.request.Request(url, data=open(local, "rb"), method="POST")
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
        die("git %s 失败:\n%s" % (" ".join(args), (p.stderr or p.stdout).strip()))
    return p.stdout.strip()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", default="z-tools", help="仓库名，默认 z-tools")
    ap.add_argument("--desc", default="GLM Coding Plan 拼车额度管理桌面客户端（本机代理计量 / 我的与对方用量拆分 / 双更新源）")
    ap.add_argument("--private", action="store_true", help="建私有仓库（默认公开）")
    ap.add_argument("--tag", default=TAG)
    ap.add_argument("--skip-assets", action="store_true", help="只建仓+push，不发 Release")
    args = ap.parse_args()

    token = (os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN") or "").strip()
    if not token:
        die("未设置 GITHUB_TOKEN。\n"
            "  Windows:  set GITHUB_TOKEN=ghp_xxx\n"
            "  Linux:    export GITHUB_TOKEN=ghp_xxx\n"
            "  生成地址: https://github.com/settings/tokens  （勾选 repo）")

    # ---------- 1. 身份 ----------
    st, me = api("GET", "/user", token)
    if st != 200:
        die("Token 无效或无权限（HTTP %s）：%s" % (st, me.get("message")))
    login = me["login"]
    print("==> 已认证：%s" % login)

    # ---------- 2. 建仓库 ----------
    st, repo = api("GET", "/repos/%s/%s" % (login, args.repo), token)
    if st == 200:
        print("==> 仓库已存在：%s" % repo["html_url"])
    elif st == 404:
        print("==> 创建仓库 %s/%s（%s）" % (login, args.repo, "私有" if args.private else "公开"))
        st, repo = api("POST", "/user/repos", token, {
            "name": args.repo,
            "description": args.desc,
            "private": bool(args.private),
            "has_issues": True,
            "has_wiki": False,
            "auto_init": False,
        })
        if st not in (200, 201):
            die("建仓失败（HTTP %s）：%s" % (st, repo.get("message") or repo))
        print("    完成：%s" % repo["html_url"])
    else:
        die("查询仓库失败（HTTP %s）：%s" % (st, repo.get("message")))

    clone_url = "https://x-access-token:%s@github.com/%s/%s.git" % (token, login, args.repo)
    safe_url = "https://github.com/%s/%s.git" % (login, args.repo)

    # ---------- 3. push ----------
    branch = git("rev-parse", "--abbrev-ref", "HEAD")
    if branch != "main":
        git("branch", "-M", "main")
        branch = "main"
    remotes = git("remote").split()
    if "origin" in remotes:
        git("remote", "set-url", "origin", clone_url)
    else:
        git("remote", "add", "origin", clone_url)
    print("==> 推送 %s → %s" % (branch, safe_url))
    git("push", "-u", "origin", branch, "--force")
    # 把 remote 还原成不含 token 的地址，避免明文留在 .git/config
    git("remote", "set-url", "origin", safe_url)
    print("    完成（remote 已还原为无凭据地址）")

    if args.skip_assets:
        print("\n完成。仓库：%s" % repo["html_url"])
        return

    # ---------- 4. Release ----------
    st, rel = api("GET", "/repos/%s/%s/releases/tags/%s" % (login, args.repo, args.tag), token)
    if st == 200:
        print("==> Release %s 已存在，复用" % args.tag)
    else:
        print("==> 创建 Release %s" % args.tag)
        body = (
            "## Z-tools %s\n\n"
            "GLM Coding Plan 拼车额度管理桌面客户端。\n\n"
            "### 安装\n"
            "1. 下载 `Z-tools-Setup-%s.exe`，双击安装（Windows 10 及以上）\n"
            "2. 首次运行如遇 SmartScreen 提示：更多信息 → 仍要运行\n"
            "3. 打开软件，填入号主给的 K，点「测试连接」\n"
            "4. 设置 → 客户端接入 → 一键写入 Claude Code 配置\n\n"
            "### 自动更新\n"
            "设置 → 更新源填 `https://github.com/%s/%s/releases/latest/download/`\n" % (VERSION, VERSION, login, args.repo)
        )
        st, rel = api("POST", "/repos/%s/%s/releases" % (login, args.repo), token, {
            "tag_name": args.tag,
            "name": "Z-tools %s" % VERSION,
            "body": body,
            "draft": False,
            "prerelease": False,
        })
        if st not in (200, 201):
            die("建 Release 失败（HTTP %s）：%s" % (st, rel.get("message") or rel))
        print("    %s" % rel["html_url"])

    # ---------- 5. 上传资产 ----------
    if not os.path.isdir(ASSETS):
        print("!! 资产目录不存在，跳过上传：%s" % ASSETS)
    else:
        existing = {a["name"] for a in rel.get("assets", [])}
        upload_url = rel["upload_url"]
        for name in sorted(os.listdir(ASSETS)):
            local = os.path.join(ASSETS, name)
            if not os.path.isfile(local):
                continue
            size_mb = os.path.getsize(local) / 1048576
            if name in existing:
                print("    跳过已存在：%s" % name)
                continue
            print("    上传 %-32s %6.1f MB ..." % (name, size_mb), end="", flush=True)
            st, res = upload_asset(upload_url, token, local, name)
            if st in (200, 201):
                print(" OK")
            else:
                print(" 失败（HTTP %s）%s" % (st, res.get("message") or res))

    # ---------- 6. 结果 ----------
    print("\n" + "=" * 60)
    print("仓库      : %s" % repo["html_url"])
    print("Release   : %s/releases/tag/%s" % (repo["html_url"], args.tag))
    print("更新源填  : %s/releases/latest/download/" % repo["html_url"])
    print("=" * 60)


if __name__ == "__main__":
    main()
