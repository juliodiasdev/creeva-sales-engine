# Caddy: acrescente este bloco ao seu Caddyfile e recarregue (sudo systemctl reload caddy).
# O HTTPS é automático. Troque __DOMINIO__ e __PORTA__.
__DOMINIO__ {
    reverse_proxy 127.0.0.1:__PORTA__
}
