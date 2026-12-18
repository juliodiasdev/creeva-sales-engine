#!/usr/bin/env bash
# Mostra o que já existe na VPS, SÓ LEITURA: não instala, não altera, não apaga e não imprime
# senhas (nenhuma variável de ambiente de container é exibida).
# Uso:  bash inspect.sh > vps-inspecao.txt   e cole o conteúdo na conversa com o Claude.
set -u

section() { printf '\n===== %s =====\n' "$1"; }
have() { command -v "$1" >/dev/null 2>&1; }
SUDO=""; if [ "$(id -u)" -ne 0 ] && have sudo && sudo -n true 2>/dev/null; then SUDO="sudo -n"; fi

section "Sistema"
. /etc/os-release 2>/dev/null && echo "SO: ${PRETTY_NAME:-?}"
echo "Kernel: $(uname -r)  Arquitetura: $(uname -m)"
echo "Ligada há: $(uptime -p 2>/dev/null || true)"
echo "CPUs: $(nproc 2>/dev/null)"
free -h 2>/dev/null | sed -n '1,3p'
echo "Swap: $(swapon --show --noheadings 2>/dev/null | wc -l) área(s)"
df -h / /var/lib/docker /opt 2>/dev/null | awk 'NR==1 || !seen[$1$6]++'

section "Docker"
if have docker; then
  docker --version 2>/dev/null
  docker compose version 2>/dev/null || echo "docker compose (plugin) NÃO encontrado"
  have docker-compose && echo "docker-compose (v1) também instalado: $(docker-compose version --short 2>/dev/null)"
  echo "Usuário no grupo docker: $(id -nG | tr ' ' '\n' | grep -qx docker && echo sim || echo não) (usuário: $(id -un))"
  section "Containers (nome | imagem | estado | portas)"
  $SUDO docker ps -a --format '{{.Names}} | {{.Image}} | {{.Status}} | {{.Ports}}' 2>&1 | head -60
  section "Projetos docker compose"
  $SUDO docker compose ls -a 2>&1 | head -30
  section "Redes docker"
  $SUDO docker network ls --format '{{.Name}} | {{.Driver}} | {{.Scope}}' 2>&1 | head -30
  section "Volumes (quantidade e tamanho total)"
  $SUDO docker system df 2>&1 | head -8
else
  echo "Docker NÃO está instalado."
fi

section "Portas em escuta (porta | processo)"
if have ss; then $SUDO ss -tlnpH 2>/dev/null | awk '{print $4 " | " $6}' | sort -u | head -50; fi

section "Proxy reverso / painel de hospedagem"
for p in caddy nginx apache2 httpd traefik haproxy; do
  if pgrep -x "$p" >/dev/null 2>&1 || systemctl is-active --quiet "$p" 2>/dev/null; then echo "ATIVO: $p"; fi
done
$SUDO docker ps --format '{{.Names}} {{.Image}}' 2>/dev/null | grep -iE 'traefik|caddy|nginx-proxy|nginx-proxy-manager|npm|coolify|easypanel|dokploy|portainer|cloudflared|swag' | sed 's/^/Container de infra: /'
for d in /etc/caddy /etc/nginx/conf.d /etc/nginx/sites-enabled /etc/traefik /data/coolify /etc/easypanel /etc/dokploy; do
  [ -e "$d" ] && echo "Existe: $d"
done
[ -d /etc/nginx/sites-enabled ] && ls /etc/nginx/sites-enabled 2>/dev/null | sed 's/^/  site nginx: /'
[ -d /etc/nginx/conf.d ] && ls /etc/nginx/conf.d 2>/dev/null | sed 's/^/  conf nginx: /'
[ -f /etc/caddy/Caddyfile ] && grep -E '^[^ #{}].*\{' /etc/caddy/Caddyfile 2>/dev/null | sed 's/^/  caddy: /' | head -30
have certbot && echo "certbot instalado"

section "Firewall"
if have ufw; then $SUDO ufw status 2>&1 | head -20; fi
have firewall-cmd && $SUDO firewall-cmd --list-all 2>&1 | head -15
$SUDO iptables -S INPUT 2>/dev/null | head -8

section "Onde ficam os projetos (apenas nomes)"
for d in /opt /srv /var/www /home/*; do
  [ -d "$d" ] && printf '%s: ' "$d" && ls -1 "$d" 2>/dev/null | head -25 | tr '\n' ' ' && echo
done

section "Serviços systemd de aplicações (ativos)"
systemctl list-units --type=service --state=running --no-legend 2>/dev/null | awk '{print $1}' | grep -viE 'systemd|dbus|ssh|cron|rsyslog|getty|network|polkit|udev|multipathd|snapd|unattended|irqbalance|qemu|chrony|ntp|cloud-|docker|containerd|ufw|fail2ban|apparmor|ModemManager|packagekit|serial|user@|lvm|dm-|accounts|thermald|upower|wpa|bluetooth|avahi|cups|gdm|lightdm' | head -25

section "Segurança básica"
echo "Login root por SSH: $($SUDO sshd -T 2>/dev/null | awk '/^permitrootlogin/{print $2}')"
echo "Senha no SSH: $($SUDO sshd -T 2>/dev/null | awk '/^passwordauthentication/{print $2}')"
have fail2ban-client && echo "fail2ban: $(systemctl is-active fail2ban 2>/dev/null)"

section "Fim"
echo "Gerado em $(date -u +%Y-%m-%dT%H:%M:%SZ). Nada foi alterado."
