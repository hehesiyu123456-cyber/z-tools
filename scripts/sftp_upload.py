#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把自建更新源的三个发布物传到自己服务器（paramiko SFTP）

用法（服务器地址与账号全部由环境变量提供，源码里不含任何内网信息）：
    export UPDATES_SSH_HOST=<主机>
    export UPDATES_SSH_USER=<账号>
    export UPDATES_SSH_PASSWORD=<密码>
    export UPDATES_SSH_DEST=<目标目录>
    python scripts/sftp_upload.py --files latest.yml Z-tools-Setup-x.y.z.exe ...

约定：
- 主机 / 账号 / 目标目录 / 密码一律从环境变量读，缺失时退出码 2，绝不内置默认值
- 密码不打印、不落盘
- 每个文件打印 `文件名  字节数`，全部成功打印 `OK`
"""
from __future__ import annotations

import argparse
import os
import posixpath
import sys

HOST_ENV = "UPDATES_SSH_HOST"
USER_ENV = "UPDATES_SSH_USER"
DEST_ENV = "UPDATES_SSH_DEST"
PASSWORD_ENV = "UPDATES_SSH_PASSWORD"
PORT_ENV = "UPDATES_SSH_PORT"


def die(msg: str, code: int = 1):
    print("✗ " + msg, file=sys.stderr, flush=True)
    sys.exit(code)


def main(argv: list[str] | None = None):
    ap = argparse.ArgumentParser(description="把发布物 SFTP 上传到自建更新源服务器")
    ap.add_argument("--files", nargs="+", required=True, help="待上传的本地文件（可多个）")
    ap.add_argument("--dest", default="", help="服务器目标目录，缺省读 %s" % DEST_ENV)
    ap.add_argument("--port", type=int, default=0, help="SSH 端口，缺省读 %s 或 22" % PORT_ENV)
    ap.add_argument("--timeout", type=int, default=60, help="连接超时秒数，默认 60")
    args = ap.parse_args(argv)

    host = os.environ.get(HOST_ENV, "").strip()
    user = os.environ.get(USER_ENV, "").strip()
    dest = (args.dest or os.environ.get(DEST_ENV, "")).strip()
    port = args.port or int(os.environ.get(PORT_ENV, "22") or 22)
    password = os.environ.get(PASSWORD_ENV, "")

    if not (host and user and dest):
        print(
            "未设置 %s / %s / %s，跳过自建源上传（仅本次不传，GitHub Release 不受影响）"
            % (HOST_ENV, USER_ENV, DEST_ENV),
            file=sys.stderr,
            flush=True,
        )
        return 2

    if not password:
        # 退出码 2：表示「缺少凭据」，与「上传失败」区分开，方便 Node 侧只警告不中断
        print(
            "未设置 %s，跳过自建源上传（仅本次不传，GitHub Release 不受影响）" % PASSWORD_ENV,
            file=sys.stderr,
            flush=True,
        )
        return 2

    # 先校验本地文件，避免连上服务器才发现路径写错
    missing = [f for f in args.files if not os.path.isfile(f)]
    if missing:
        die("本地文件不存在：%s" % ", ".join(missing))

    try:
        import paramiko
    except ImportError:
        die("缺少 paramiko，请先执行：pip install paramiko")

    transport = None
    sftp = None
    try:
        transport = paramiko.Transport((host, port))
        transport.banner_timeout = args.timeout
        transport.connect(username=user, password=password)
        sftp = paramiko.SFTPClient.from_transport(transport)
        if sftp is None:
            die("建立 SFTP 通道失败")

        for local in args.files:
            name = os.path.basename(local)
            size = os.path.getsize(local)
            remote = posixpath.join(dest, name)
            sftp.put(local, remote)
            print("%s  %d" % (name, size), flush=True)
    except Exception as exc:  # noqa: BLE001 - 网络/认证错误统一收敛成非 0 退出
        die("SFTP 上传失败：%s" % exc)
    finally:
        if sftp is not None:
            sftp.close()
        if transport is not None:
            transport.close()

    print("OK", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
