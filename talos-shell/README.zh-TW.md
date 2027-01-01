# Talos

> 百步蛇守護的青銅巨人。

## 故事

希臘神話裡，Hermes 是眾神的信使，腳踩飛鞋，穿梭於神界與人間，傳遞訊息、引路、守護旅人。Nous Research 的 **Hermes Agent** 承襲這個名字：一個住在你電腦裡的 AI 代理，替你跑腿、傳話、辦事。

但 Hermes 的桌面版穿了一身沉重的盔甲——Electron。它把整個 Chromium 瀏覽器背在身上，安裝包近 1GB，啟動慢、吃記憶體，sidebar 還被 iframe 的沙箱綁住手腳，跨站頁面載不進來、操作不了。

於是 Talos 誕生了。

神話中，**Talos（塔羅斯）** 是火神 Hephaestus 鑄造的青銅巨人，奉宙斯之命守護克里特島，每日繞島三圈巡邏，不知疲倦。他不是信使，他是守衛——堅固、輕盈（相對於他的力量）、只做一件事並做到極致。

Talos 是 Hermes 的守護者外殼：

- **Hermes 負責思考**：Python 後端、agent 邏輯、工具呼叫，全部保留，一行不改。
- **Talos 負責身軀**：Rust + Tauri 原生外殼，取代 Electron。不再背著 Chromium，安裝包從近 1GB 降到幾十 MB。
- **Sidebar 用原生 child webview**，不再受 iframe 沙箱限制：Rust 直接定位、縮放、注入 JS，任何網站都能載入與操作。

信使依然飛翔，只是換了一副青銅身軀。

## 百步蛇

Talos 的主視覺是台灣原住民的**百步蛇圖騰**。

百步蛇是排灣族與魯凱族的聖蛇、祖靈的化身，傳說中牠守護部落，百步之內無人能犯。牠盤踞靜候、紋路如菱形幾何的鎧甲——和青銅巨人一樣，是守護者，不是侵略者。

希臘的青銅守衛，披上台灣的聖蛇紋路。這是 Talos 的樣子。

## 與 Hermes 的關係

Talos 源自 [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent)（MIT License），是其桌面體驗的 Rust 重鑄：

| | Hermes（upstream） | Talos |
|---|---|---|
| Agent 後端 | Python | Python（不變） |
| 桌面外殼 | Electron + Chromium | Rust + Tauri（系統 webview） |
| Sidebar | iframe（受沙箱限制） | 原生 child webview |
| 安裝包 | ~1GB AppImage | 幾十 MB（目標） |
| 平台 | 跨平台 | Linux/Ubuntu 優先 |
| 介面 | GUI + TUI | GUI only |

Talos 不是 Hermes 的競爭者，而是它的另一種身軀。Hermes 的智慧，Talos 的鎧甲。

## 授權

MIT License。原始版權 © 2025 Nous Research，詳見 [LICENSE](LICENSE)。
Talos 為獨立專案，與 Nous Research 無隸屬關係；Hermes 名稱與商標屬其原權利人。
