---
marp: true
theme: explainer
header: セキュリティ
paginate: false
class: wide
---

<!-- _class: title wide -->

# WAFとは

Webアプリを守る、専用の門番

---

# WAFの置き場所

<div class="diagram">
<svg viewBox="0 0 1240 300" width="1240" height="300" xmlns="http://www.w3.org/2000/svg" font-family="sans-serif">
  <defs><marker id="a" markerWidth="12" markerHeight="12" refX="10" refY="6" orient="auto"><path d="M0,0 L12,6 L0,12 z" fill="#0f172a"/></marker></defs>
  <rect x="20" y="90" width="230" height="120" rx="20" fill="#e2e8f0" stroke="#475569" stroke-width="3"/>
  <text x="135" y="162" font-size="32" text-anchor="middle" fill="#0f172a">利用者</text>
  <rect x="500" y="70" width="240" height="160" rx="20" fill="#fef3c7" stroke="#f59e0b" stroke-width="5"/>
  <text x="620" y="162" font-size="40" font-weight="700" text-anchor="middle" fill="#92400e">WAF</text>
  <rect x="990" y="90" width="230" height="120" rx="20" fill="#e0f2fe" stroke="#0ea5e9" stroke-width="3"/>
  <text x="1105" y="162" font-size="32" text-anchor="middle" fill="#0f172a">Webサーバー</text>
  <line x1="250" y1="150" x2="496" y2="150" stroke="#0f172a" stroke-width="5" marker-end="url(#a)"/>
  <line x1="740" y1="150" x2="986" y2="150" stroke="#0f172a" stroke-width="5" marker-end="url(#a)"/>
  <text x="620" y="268" font-size="26" text-anchor="middle" fill="#475569">リクエストの中身を見て、怪しいものを止める</text>
</svg>
</div>

---

# WAFが止める攻撃

<div class="keypoint">アプリの穴を狙う通信を、手前で止める</div>

- **SQLインジェクション**：データベースを不正に操作する
- **クロスサイトスクリプティング**：偽のスクリプトを実行させる
- 通常のファイアウォールでは見えない、通信の中身を検査する

---

# まとめ

<div class="keypoint">WAFは、Webアプリ専用の門番</div>

- Webサーバーの手前に置く
- 修正が間に合わない脆弱性の、時間かせぎにもなる
