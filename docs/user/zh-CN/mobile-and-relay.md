---
title: "移动端配对、Relay 远程连接与随时审批"
description: "无需公网 IP 或开放防火墙端口，通过一次性配对码与独立设备令牌，将 iOS / Android 手机安全连接到你的本地 Botvis 桌面端。"
category: "guide"
section: "mobile-remote"
tags: ["移动端", "Relay", "远程配对", "审批"]
publishedAt: "2026-12-11"
updatedAt: "2026-12-11"
author: "Botvis Team"
draft: false
featured: false
order: 60
---

当你在外面喝咖啡或通勤时，依然可以随时查看电脑上正在跑的 Coding Agent、语音下发新任务或一键审批高危操作——且**不需要开放本机端口、不需要配置内网穿透或 VPN**。

## 零入站端口 Relay 原理

Botvis 桌面端（或无头服务端 `botvis-server`）基于 **Relay & Mobile Protocol v1**，主动向 Relay 中继服务器建立**纯出站（Outbound-only）加密帧隧道**：

- **零入站端口**：在家用宽带、公司内网 NAT 或公共 Wi-Fi 下均可开箱即用。
- **动态轮换凭证**：桌面端使用 12 小时自动轮换的 HMAC 引导凭证与中继通信。
- **独立设备令牌**：每台已配对手机都会获得独立的 SHA-256 哈希设备令牌（`bv_dev_*`），可在桌面端随时单独吊销，互不影响。

## 3 步完成手机配对

1. **在桌面端开启远程访问**：进入 **设置 → 远程与移动端**，开启 Relay 连接后点击 **配对新设备**。
2. **获取一次性配对码**：桌面端会生成二维码以及形如 `XXXX-XXXX-XXXX-XXXX` 的短时效一次性配对码。
3. **手机端扫码绑定**：打开 Botvis iOS / Android App，扫码或手动输入配对码即可完成绑定。

> 安全提示：配对码仅单次有效且超时自动失效，请勿将配对码截图发送至公开群聊。

## 移动端核心体验

- **实时盯盘**：随时查看所有 Bot 与跨项目子执行器的运行进度。
- **随时审批不卡顿**：遇到 `git_push`、`deploy`、`delete_resource` 或记忆演进提案时，直接在手机上查看摘要与 Diff 并一键放行，避免长任务因你离开电脑而无限等待。
- **随时派活与语音输入**：通过文字或语音向任意 Bot / `@Project` 派发新需求。
- **全局收件箱同步**：在手机上处理 Needs-Action 待办，已读状态与桌面端实时一致。

## 常驻工作站 / VPS 无头模式

如果你习惯把代码放在 24 小时开机的 Mac mini、Linux 工作站或云服务器上，可以直接运行无头版 `botvis-server` 并开启 Relay，笔记本与手机即可同时远程接入同一个控制面。
