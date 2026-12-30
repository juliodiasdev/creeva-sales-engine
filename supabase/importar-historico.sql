-- Traz para o chat as mensagens recebidas nas versões 0.x (tabela whatsapp_events).
-- Só acrescenta: não altera nem apaga a tabela antiga. Pode rodar mais de uma vez.
with e as (
  select id, wamid, direction, status, phone, name, raw, event_at, created_at, media,
    case media
      when 'audio' then 'Áudio' when 'image' then 'Foto' when 'video' then 'Vídeo'
      when 'document' then 'Documento' when 'sticker' then 'Figurinha' else body
    end as body,
    case
      when phone ~ '^55[1-9][0-9][6-9][0-9]{7}$' then left(phone, 4) || '9' || right(phone, 8)
      else phone
    end as chave
  from whatsapp_events
  cross join lateral (
    select case
      when body like '[áudio recebid%' then 'audio'
      when body like '[imagem recebid%' then 'image'
      when body like '[vídeo recebid%' then 'video'
      when body like '[documento recebid%' then 'document'
      when body like '[figurinha recebid%' then 'sticker'
    end as media
  ) m
  where phone is not null and body is not null and direction in ('IN', 'OUT')
), pessoas as (
  insert into chat_contacts (phone, wa_number, name, last_message, last_direction, last_message_at, created_at)
  select distinct on (chave)
    chave, phone,
    (select x.name from e x where x.chave = e.chave and x.name is not null order by x.id desc limit 1),
    body, direction, coalesce(event_at, created_at),
    (select min(x.created_at) from e x where x.chave = e.chave)
  from e
  order by chave, coalesce(event_at, created_at) desc, id desc
  -- Quem já escreveu no chat novo mantém a última mensagem, mas também recebe o histórico.
  on conflict (channel, phone) do update set phone = excluded.phone
  returning id, phone
)
insert into chat_messages (contact_id, wamid, direction, author, body, media, raw, status, seen, sent_at, created_at)
select distinct on (e.wamid)
  p.id, e.wamid, e.direction,
  case when e.direction = 'IN' then 'CONTACT' when e.status = 'human' then 'PHONE' else 'HUMAN' end,
  e.body,
  e.media,
  case when e.media is not null then e.raw end,
  case
    when e.direction = 'IN' then 'received'
    when exists (select 1 from whatsapp_events s where s.wamid = e.wamid and s.status = 'read') then 'read'
    when exists (select 1 from whatsapp_events s where s.wamid = e.wamid and s.status = 'delivered') then 'delivered'
    else 'sent'
  end,
  0, coalesce(e.event_at, e.created_at), e.created_at
from e
join pessoas p on p.phone = e.chave
order by e.wamid, e.id
on conflict (contact_id, wamid) do nothing;
