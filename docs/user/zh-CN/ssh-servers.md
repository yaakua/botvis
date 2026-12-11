---
title: "轻量级无安装 SSH 服务器管理"
description: "无需在远程服务器安装任何客户端或 Agent，直接纳管你的 VPS 与生产主机，让 Bot 安全执行诊断命令、查看日志并读写配置文件。"
category: "guide"
section: "workflows"
tags: ["SSH", "服务器运维", "远程操作"]
publishedAt: "2026-12-11"
updatedAt: "2026-12-11"
author: "Botvis Team"
draft: false
featured: false
order: 90
---

并不是每台远程服务器都适合安装一整套 Agent 守护进程。针对生产 VPS、测试机、Docker 宿主机或边缘节点，Botvis 提供**轻量级、免安装的 SSH 服务器管理**能力。

## 远程主机零侵入

只需在 Botvis 中保存 SSH 主机信息（地址、端口、用户名以及密钥或密钥库引用），Bot 即可通过标准 SSH 协议直接操作该主机——**远程服务器无需安装任何额外软件或常驻进程**。

## Bot 内置的 SSH 运维能力

获得授权的 Bot 可直接调用以下四项能力：

- **`botvis_list_ssh_hosts`**：列出已纳管的 SSH 服务器及其环境标识。
- **`botvis_ssh_exec`**：执行巡检与运维命令（如 `docker ps`、`systemctl status`、`nginx -t`、查看实时日志或触发部署脚本）。
- **`botvis_ssh_read_file`**：直接读取远程配置文件（如 Nginx 站点配置、`docker-compose.yml`、systemd unit），免去手动复制。
- **`botvis_ssh_write_file`**：安全写入或更新远程配置文件，避免复杂 shell 转义出错。

## 安全与密钥库联动

- **凭证加密托管**：SSH 私钥与口令可存放在本地 **AES-256-GCM 加密 Secret Vault** 中，绝不以明文出现在对话提示词里。
- **读写分级审批**：结合风险审批策略，你可以让只读巡检（查日志、看容器状态）自动放行，而重启服务、修改配置或执行部署脚本时在桌面端或手机端弹窗等你确认。
- **全链路审计**：所有远程执行的命令与文件写入均记录在只追加审计日志中，随时可追溯。
