# Avisos: caída, fallos y ataques

Un servidor que se ha caído no puede avisar de que se ha caído. Por eso hay **tres capas**, y conviene tener las tres.

| Capa | Detecta | Quién avisa |
|---|---|---|
| 1. Monitor externo de `/health` | Servidor caído, Nginx caído, certificado caducado, base de datos que no responde | Un servicio externo |
| 2. Latido (*heartbeat*) | Que Praxon deje de funcionar sin que nadie lo vea (proceso colgado, máquina perdida) | Un servicio externo, cuando dejan de llegar los latidos |
| 3. Avisos internos por correo | Intentos de ataque, cambios en los administradores, pausa, tope de gasto, auditoría que no se puede escribir, reinicios | Praxon, por SMTP |

## 1. Monitor externo (obligatorio)

Crea una comprobación en un servicio externo (UptimeRobot, Better Stack, Uptime Kuma en otra máquina…) sobre `https://TU_DOMINIO/health`, cada minuto, con aviso por correo y por móvil. Responde 200 si todo va bien y 503 si PostgreSQL falla.

Además, en DigitalOcean activa las alertas de **Monitoring** del Droplet (CPU, memoria, disco) y del clúster de PostgreSQL.

## 2. Latido

Praxon llama a una dirección externa cada `HEARTBEAT_MINUTES` minutos **solo si está sano** (comprueba también la base de datos). Cuando dejan de llegar, el servicio externo avisa. Sirve healthchecks.io (gratuito) o el apartado *heartbeat* de UptimeRobot / Better Stack:

1. Crea una comprobación con periodo de 1 minuto y margen de 3 a 5.
2. Copia su URL de latido en `/opt/praxon/.env`: `HEARTBEAT_URL=https://hc-ping.com/…`
3. `docker compose up -d` y comprueba que el servicio la marca como activa.

La URL es un secreto: quien la conozca puede fingir que Praxon está vivo.

## 3. Avisos internos por correo

Configura en `.env` los destinatarios (separados por comas) y el SMTP (`EMAIL_SMTP`, `EMAIL_USER`, `EMAIL_PASS`, `EMAIL_FROM`; son los mismos de la consola):

```
ALERT_EMAIL_TO=cto@raypa.com,sistemas@raypa.com
```

Praxon avisa cuando:

| Aviso | Umbral |
|---|---|
| Tickets de Salesforce con firma falsa | 10 en 10 minutos |
| Fallos repetidos al conectar cuentas de Salesforce | 5 en 10 minutos |
| Una autorización de Salesforce era de otra cuenta (posible intento de enlazar una cuenta ajena) | cada vez |
| Muchos tickets rechazados | 40 en 10 minutos |
| Accesos fallidos al WebSocket | 10 en 10 minutos |
| Intentos fallidos en la consola (contraseña o código) | 5 en 10 minutos |
| Una conexión inunda de mensajes | cada vez |
| Se crea, borra o desbloquea un administrador | cada vez |
| Se activa o desactiva la pausa de emergencia | cada vez |
| Cambia el nivel del tope de gasto del modelo | cada vez |
| No se puede escribir la auditoría | como mucho cada 10 minutos |
| Praxon arranca | como mucho una vez cada `ALERT_COOLDOWN_MINUTES` |

Si el mismo aviso se repite, no llega más de uno cada `ALERT_COOLDOWN_MINUTES` (30 por defecto) y el siguiente dice cuántos se omitieron. El correo **nunca incluye textos de clientes, argumentos ni resultados**: solo el tipo de evento, la IP, la organización y el usuario.

Un aviso de "Praxon arrancado" que no esperabas significa que el servidor se está reiniciando solo: mira `docker compose logs praxon`.

## Qué hacer al recibir un aviso

Sigue `docs/incidentes.md`. Si dudas, pausa Praxon desde la consola de administración y después investiga.

## Límites

- Los avisos internos dependen del SMTP: si el correo falla, se escribe en el log del contenedor y no hay reintento. Por eso las capas 1 y 2, que no dependen de Praxon, son las importantes.
- No detectan un atacante que ya controle el servidor y apague los avisos: para eso están los registros de Salesforce (Login History, Event Monitoring) y el monitor externo.
