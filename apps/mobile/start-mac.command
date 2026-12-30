#!/bin/zsh
set -eu
cd "${0:A:h}"
export PATH="/opt/homebrew/opt/node@24/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if [[ ! -x node_modules/.bin/expo ]]; then
  echo '请先在 FocusLoop 项目根目录执行 pnpm install。'
  exit 1
fi
echo '请在可信 Wi-Fi 下使用。用 Expo Go 打开下方二维码，再从手机端扫描电脑首页的配对码。'
echo '按 Control + C 停止开发服务。'
export EXPO_NO_TELEMETRY=1
exec node_modules/.bin/expo start --go --lan
