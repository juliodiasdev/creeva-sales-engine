# Nginx (modelo da documentação oficial da Evolution API). Troque __DOMINIO__ e __PORTA__.
# Salve em /etc/nginx/sites-available/evolution, ligue com:
#   sudo ln -s /etc/nginx/sites-available/evolution /etc/nginx/sites-enabled/evolution
#   sudo nginx -t && sudo systemctl reload nginx
#   sudo certbot --nginx -d __DOMINIO__        # HTTPS
server {
    listen 80;
    server_name __DOMINIO__;

    location / {
        proxy_pass http://127.0.0.1:__PORTA__;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
