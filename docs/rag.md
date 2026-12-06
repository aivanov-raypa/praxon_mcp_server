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

Opciones de ámbito: `--subgroup --family --group --series --model`. Los PDF se convierten antes a texto (aún no hay extracción).

## Límites y pendiente

- El SQL de `store_pg.js` está probado con un doble de `db.query`, no contra pgvector (PGlite no lo incluye): ejecutar `knowledge check` en el servidor antes de ingerir.
- Los nombres de campo de `Asset`/`Product2` en `getCaseEquipment` salen del Apex del repositorio de Salesforce y deben confirmarse en la org.
- Fases siguientes: consola de administración, extracción de PDF, historial (casos, correos, WO, SA, informes) con anonimización y nueva comprobación de permisos con el token del agente, y recambios vía MyRAYPA/SAP.
