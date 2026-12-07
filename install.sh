#!/usr/bin/env bash
# dsh-work 一键安装：检查依赖 → 安装项目依赖 → pnpm dev:setup（.env、开发数据库、DSH、执行镜像）→ 后台启动服务。
# 可以重复运行：已完成的步骤只做检查。
set -euo pipefail

cd "$(dirname "$0")"
root=$(pwd)
log_dir="$root/logs/dev"
server_port=${DSH_WORK_SERVER_PORT:-4190}
admin_port=${DSH_WORK_ADMIN_PORT:-4180}
workbench_port=${DSH_WORK_WORKBENCH_PORT:-4174}

ok() { printf '✓ %s\n' "$*"; }
step() { printf '+ %s\n' "$*"; }
fail() {
  printf '✗ %s\n' "$1" >&2
  shift
  for line in "$@"; do printf '  %s\n' "$line" >&2; done
  exit 1
}

# 1. Node 与 Docker（只检查，不代为安装）
command -v node >/dev/null 2>&1 \
  || fail 'Node 未安装' '需要 Node 22.19+ 或 24+：https://nodejs.org/zh-cn/download'
node -e '
  const [major, minor] = process.versions.node.split(".").map(Number)
  process.exit(major >= 24 || (major === 22 && minor >= 19) ? 0 : 1)
' || fail "Node $(node --version)" '需要 22.19+ 或 24+：https://nodejs.org/zh-cn/download'
ok "Node $(node --version)"

command -v git >/dev/null 2>&1 || fail 'git 未安装' '安装 DSH 需要 git'

command -v docker >/dev/null 2>&1 \
  || fail 'Docker 未安装' '需要 Docker 26+：https://docs.docker.com/get-started/get-docker/'
docker_version=$(docker version --format '{{.Server.Version}}' 2>/dev/null) \
  || fail 'Docker 未运行' '先启动 Docker Desktop（或 Docker 守护进程）后重新运行'
[ "${docker_version%%.*}" -ge 26 ] 2>/dev/null || fail "Docker $docker_version" '需要 26+'
ok "Docker $docker_version"

# 2. pnpm（版本以 package.json 的 packageManager 为准，由 corepack 提供）
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
pnpm_version=$(node -p 'require("./package.json").packageManager.replace(/^pnpm@/, "")')
if [ "$(pnpm --version 2>/dev/null || true)" != "$pnpm_version" ]; then
  step "启用 pnpm $pnpm_version（corepack）"
  corepack enable >/dev/null 2>&1 \
    || fail 'corepack enable 失败' '多半是 Node 安装目录没有写权限：用 nvm/fnm 安装的 Node，或运行 sudo corepack enable'
  [ "$(pnpm --version 2>/dev/null || true)" = "$pnpm_version" ] \
    || fail "pnpm 不是 $pnpm_version" "运行 corepack prepare pnpm@$pnpm_version --activate 后重新运行"
fi
ok "pnpm $pnpm_version"

# 3. 项目依赖
step '安装项目依赖'
pnpm install --frozen-lockfile

# 4. .env、开发数据库、迁移、首位管理员、DSH、执行镜像
pnpm dev:setup

# 5. 后台启动服务
ready() { curl -fsS "http://127.0.0.1:$server_port/health/ready" >/dev/null 2>&1; }
if ready; then
  ok '服务已在运行'
else
  mkdir -p "$log_dir"
  step '启动服务' "日志 $log_dir/dev-all.log"
  # 单独的进程组：停止时连同 pnpm 启动的三个开发服务一起结束。
  set -m
  nohup pnpm dev:all >"$log_dir/dev-all.log" 2>&1 &
  echo $! >"$log_dir/dev-all.pid"
  set +m
  for _ in $(seq 1 120); do
    ready && break
    kill -0 "$(cat "$log_dir/dev-all.pid")" 2>/dev/null \
      || fail '服务启动失败' "查看 $log_dir/dev-all.log"
    sleep 1
  done
  ready || fail '服务 120 秒内没有就绪' "查看 $log_dir/dev-all.log"
  ok '服务已启动'
fi

cat <<EOF

管理端   http://localhost:$admin_port/overview   登录后先在“模型治理”配置模型
员工端   http://localhost:$workbench_port/workbench
停止服务 kill -- -\$(cat logs/dev/dev-all.pid)
EOF
