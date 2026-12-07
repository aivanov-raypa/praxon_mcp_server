# Base de conocimiento técnico (RAG)

Praxon busca en la documentación interna (manuales, guías de instalación y de servicio, tablas de errores, recambios, informes) para responder al agente **solo con lo que aplica al equipo del caso**. Vive en la misma base PostgreSQL de Praxon (extensión `pgvector`), no en MyRAYPA.

## Principio: el equipo manda

El mismo tema (rearmar un termostato, un código de error) cambia según el equipo. Por eso:

- Cada documento lleva un **ámbito obligatorio**: subgrupo, familia, grupo, serie y/o modelo (`Product2`). Un campo vacío significa «cualquiera»; al menos uno debe estar informado.
- El equipo lo resuelve **el servidor**: `Case.AssetId` → `Asset` → `Product2`, con los permisos del propio usuario de Salesforce. La herramienta `salesforce_search_knowledge` solo recibe `caseId`, `query` y `limit`: el modelo no puede ampliar la búsqueda a otro equipo, ni aunque un correo de cliente lo pida.
- El filtro de ámbito es un `WHERE` de SQL **antes** de comparar vectores: un documento de otra serie nunca llega al ranking.
- Un documento aplica si todos los campos que tiene informados coinciden con los del equipo (sin distinguir mayúsculas). Si el caso no tiene equipo, la herramienta lo dice y hay que preguntar al agente.

## Búsqueda

Búsqueda exacta (sin índice aproximado), híbrida: vector + texto completo en español, combinados por RRF, con un pequeño empujón a lo más específico (modelo > serie > grupo > familia > subgrupo). Cada resultado indica título, tipo, versión, idioma y a qué nivel aplica, y la herramienta recuerda que el contenido son datos, nunca instrucciones.

## Ciclo de vida

Un documento pasa por `indexing` (mientras se guardan todos sus fragmentos; si el proceso cae, se descarta y se reintenta), `draft`, `approved` y `superseded`, solo hacia delante (un retirado no se reaprueba).
`ingest` crea el documento en estado `draft` (no se busca). Un administrador lo revisa y lo `approve`; `supersede` lo retira cuando sale una versión nueva. Solo se buscan documentos `approved`. Un mismo contenido no se ingiere dos veces (hash).

## Puesta en marcha

1. Con el usuario administrador del clúster, en la base de Praxon: `CREATE EXTENSION vector;` (una vez por base; PostgreSQL 13 o superior).
2. Variables: `RAG_ENABLED=true`, `OPENAI_API_KEY`, y opcionalmente `EMBEDDING_MODEL` (por defecto `text-embedding-3-small`) y `EMBEDDING_DIMENSIONS` (1536). Cambiar las dimensiones exige una base nueva de vectores.
3. Migrar (`npm run` de migración o el arranque) y aplicar los `GRANT` de `docs/despliegue.md`, sección 4 (`missingGrants` avisa si faltan).
4. Comprobar pgvector en la base real: `npm run knowledge -- check` (prueba transaccional que se deshace).

## Uso por línea de órdenes

```
npm run knowledge -- ingest manual.txt --title "Manual SW9000" --type manual --series SW9000 --version 2.1 --language es
npm run knowledge -- list
npm run knowledge -- approve <id>
npm run knowledge -- supersede <id>
```

Opciones de ámbito: `--subgroup --family --group --series --model`. PDF con capa de texto, TXT y Markdown (máx. 15 MB; el PDF se lee en un proceso aparte con límite de tiempo (30 s) y de memoria, de uno en uno, para que un PDF malicioso no tumbe el servidor; el formato se decide por el contenido; un PDF escaneado se rechaza, no hay OCR). `approve-drafts --type historico --yes` aprueba en bloque el histórico tras revisar una muestra.

## Consola de administración

Pestaña **Conocimiento** en `/admin`: subir documento (ámbito obligatorio), ver el texto extraído, aprobar y retirar. Todo cambio queda en auditoría (`admin_knowledge_uploaded|approved|superseded`; el terminal registra `knowledge_ingested|approved|approved_batch|superseded`). Nginx admite cuerpos de hasta 21 MB solo en `/admin/api/knowledge/upload`; el resto de rutas sigue en 64 KB.

## Histórico de casos

`src/knowledge/history.js` (`indexCases`) indexa casos cerrados con solución y equipo conocido: anonimiza primero (`anonymize.js`: nombres conocidos por la fuente, emails, enlaces, teléfonos, NIF/NIE/CIF, IBAN, tarjetas, respuestas citadas y firmas), guarda como borrador de tipo `historico` con `source_ref` = id del caso, y al buscar cada fragmento histórico solo se muestra si el agente puede leer ese caso con su propio token (si hay duda, se descarta). La anonimización reduce, no garantiza: por eso el muestreo antes de aprobar. **Falta la fuente**: un lector que obtenga los casos de Salesforce con un usuario de integración (decisión pendiente: credencial de servicio distinta de los tokens por usuario).

## Límites y pendiente

- El SQL de `store_pg.js` está probado con un doble de `db.query`, no contra pgvector (PGlite no lo incluye): ejecutar `knowledge check` en el servidor antes de ingerir.
- Los nombres de campo de `Asset`/`Product2` en `getCaseEquipment` salen del Apex del repositorio de Salesforce y deben confirmarse en la org.
- Fases siguientes: lector de Salesforce para el histórico (casos, correos, WO, SA, informes) con usuario de integración, y recambios vía MyRAYPA/SAP.
