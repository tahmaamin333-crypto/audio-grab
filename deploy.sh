#!/usr/bin/env bash
# نشر الريبو على جيت هب وتشغيل GitHub Pages
# الاستخدام:  GH_TOKEN=github_pat_xxx bash deploy.sh
set -euo pipefail

OWNER="tahmaamin333-crypto"
REPO="audio-grab"
TOKEN="${GH_TOKEN:?لازم تحط التوكن في GH_TOKEN}"

api() { curl -sS -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2022-11-28" "$@"; }

echo "== 1) إنشاء الريبو (لو مش موجود) =="
api -X POST https://api.github.com/user/repos \
  -d "{\"name\":\"$REPO\",\"description\":\"سجّل من لينك — أداة تسجيل صوت/فيديو من لينك\",\"private\":false,\"has_issues\":true,\"has_wiki\":false}" \
  -o /tmp/repo.json -w "HTTP %{http_code}\n" || true
python3 - <<'PY'
import json
d=json.load(open('/tmp/repo.json'))
print('repo:', d.get('full_name'), '| url:', d.get('html_url'), '| error:', d.get('message',''))
PY

echo "== 2) دفع الملفات =="
git remote remove origin 2>/dev/null || true
git remote add origin "https://x-access-token:${TOKEN}@github.com/${OWNER}/${REPO}.git"
git push -u origin main --force

echo "== 3) تشغيل Pages من فرع main =="
api -X POST "https://api.github.com/repos/${OWNER}/${REPO}/pages" \
  -d '{"source":{"branch":"main","path":"/"}}' -o /tmp/pages.json -w "HTTP %{http_code}\n" || true
cat /tmp/pages.json | head -5

echo "== 4) استنى النشر =="
for i in $(seq 1 30); do
  code=$(curl -s -o /dev/null -w '%{http_code}' "https://${OWNER}.github.io/${REPO}/")
  echo "  محاولة $i: HTTP $code"
  [ "$code" = "200" ] && break
  sleep 10
done
echo "الرابط: https://${OWNER}.github.io/${REPO}/"
