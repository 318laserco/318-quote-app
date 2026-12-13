export const CSS = `
:root{--ink:#172033;--quiet:#5b6678;--line:#dfe5ec;--bg:#f5f7fa;--card:#fff;--accent:#dd3c32;--accent-ink:#9f2e28;--ok:#28623f;--ok-bg:#eef8f2;--warn:#805b16;--warn-bg:#fff7e6;--err-bg:#fff1f0}
*{box-sizing:border-box}
body{margin:0;font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:var(--ink);background:var(--bg)}
a{color:inherit}
header.top{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:12px 24px;background:#101b2c;color:#fff}
header.top .brand{font-weight:700;text-decoration:none}
header.top form{margin:0}
.shell{display:grid;grid-template-columns:220px 1fr;min-height:calc(100vh - 52px)}
nav.side{border-right:1px solid var(--line);background:var(--card);padding:16px 12px}
nav.side h4{margin:16px 8px 4px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:var(--quiet)}
nav.side a{display:block;padding:6px 8px;border-radius:6px;text-decoration:none}
nav.side a.active{background:#eef1f5;font-weight:600}
main{padding:24px 32px;max-width:1100px}
h1{font-size:22px;margin:0 0 4px}
p.lead{color:var(--quiet);margin:0 0 20px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:18px 20px;margin-bottom:16px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:16px}
.stat strong{display:block;font-size:20px}
table{width:100%;border-collapse:collapse;background:var(--card)}
th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--quiet)}
label{display:block;font-weight:600;margin:12px 0 4px}
.hint{font-weight:400;color:var(--quiet);font-size:13px}
input[type=text],input[type=email],input[type=password],input[type=number],select,textarea{width:100%;max-width:520px;padding:8px 10px;border:1px solid #c9d1dc;border-radius:6px;font:inherit;background:#fff}
textarea{max-width:100%;min-height:180px}
button,.button{display:inline-block;margin-top:14px;padding:8px 16px;border:0;border-radius:6px;background:#101b2c;color:#fff;font:inherit;font-weight:600;cursor:pointer;text-decoration:none}
button.secondary{background:#eef1f5;color:var(--ink)}
button.danger{background:var(--accent)}
td form{display:inline}
td button{margin-top:0;padding:4px 10px;font-size:13px}
.notice{padding:10px 14px;border-radius:6px;margin-bottom:16px;font-weight:600}
.notice.ok{background:var(--ok-bg);color:var(--ok)}
.notice.error{background:var(--err-bg);color:var(--accent-ink)}
.notice.warn{background:var(--warn-bg);color:var(--warn)}
.pill{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:700;background:#eef1f5}
.pill.ok{background:var(--ok-bg);color:var(--ok)}
.pill.warn{background:var(--warn-bg);color:var(--warn)}
.pill.off{background:var(--err-bg);color:var(--accent-ink)}
code,pre{font:13px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace}
pre{white-space:pre-wrap;word-break:break-word;margin:0;max-width:420px}
.login{max-width:380px;margin:10vh auto}
@media (max-width:760px){.shell{grid-template-columns:1fr}nav.side{border-right:0;border-bottom:1px solid var(--line)}main{padding:16px}}
`;
