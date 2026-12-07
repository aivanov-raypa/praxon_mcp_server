import { useCallback, useEffect, useRef, useState } from 'react';
import { Archive, Check, Eye, FileUp } from 'lucide-react';
import { api, errorMessage, statusOf } from '../api.js';
import { useToast } from '../toast.jsx';
import { Button, Empty, Field, Input, Loading, Modal, PageHeader, Panel, Pill, Select } from '../ui.jsx';

const TYPES = { manual: 'Manual', guia_instalacion: 'Guía de instalación', guia_servicio: 'Guía de servicio', recambios: 'Recambios', errores: 'Tabla de errores', informe: 'Informe', oferta: 'Oferta', historico: 'Histórico de casos', otro: 'Otro' };
const STATUS = { draft: ['Borrador', 'warn'], approved: ['Aprobado', 'on'], superseded: ['Retirado', 'off'] };
const SCOPE = [['subgroup', 'Subgrupo'], ['family', 'Familia'], ['group', 'Grupo'], ['series', 'Serie'], ['model', 'Modelo']];
const scopeText = (scope) => SCOPE.filter(([k]) => scope[k]).map(([k, l]) => `${l.toLowerCase()} ${scope[k]}`).join(', ');

const toBase64 = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(new Error('No se ha podido leer el archivo.'));
    reader.readAsDataURL(file);
  });

const EMPTY_FORM = { title: '', docType: 'manual', version: '', language: 'es', sourceUrl: '', subgroup: '', family: '', group: '', series: '', model: '' };

function Upload({ docTypes, onDone }) {
  const toast = useToast();
  const [form, setForm] = useState(EMPTY_FORM);
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const input = useRef(null);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const hasScope = SCOPE.some(([k]) => form[k].trim());

  async function submit(e) {
    e.preventDefault();
    if (file.size > 15 * 1024 * 1024) return toast.error('El archivo supera los 15 MB.');
    if (!hasScope) return toast.error('Indica al menos un campo de equipo: sin él, el documento valdría para todos los equipos.');
    setBusy(true);
    try {
      const { data } = await api.post('/knowledge/upload', { title: form.title, docType: form.docType, version: form.version, language: form.language, sourceUrl: form.sourceUrl, scope: Object.fromEntries(SCOPE.map(([k]) => [k, form[k]])), filename: file.name, dataBase64: await toBase64(file) });
      toast.ok(data.duplicate ? 'Ya existía un documento con ese contenido y equipo (puede estar retirado).' : `Documento subido como borrador (${data.chunks} fragmentos). Revísalo y apruébalo.`);
      if (!data.duplicate) {
        setForm(EMPTY_FORM);
        setFile(null);
        if (input.current) input.current.value = '';
      }
      onDone();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title="Subir documento">
      <form onSubmit={submit} className="grid gap-4 md:grid-cols-2">
        <div className="md:col-span-2">
          <button type="button" onClick={() => input.current?.click()} onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={(e) => { e.preventDefault(); setDrag(false); setFile(e.dataTransfer.files[0] ?? null); }} className={`chamfer-sm flex w-full flex-col items-center gap-2 border border-dashed px-4 py-8 text-sm transition-colors ${drag ? 'border-accent bg-accent/10' : 'border-line hover:border-accent'}`}>
            <FileUp className="size-6 text-accent" aria-hidden />
            {file ? <span className="font-medium">{file.name}</span> : <span>Suelta aquí un PDF con texto, TXT o Markdown, o haz clic para elegirlo</span>}
            <span className="text-xs text-muted">Máximo 15 MB. Queda como borrador hasta que lo apruebes.</span>
          </button>
          <input ref={input} type="file" accept=".pdf,.txt,.md,.markdown" className="sr-only" tabIndex={-1} aria-label="Archivo" onChange={(e) => setFile(e.target.files[0] ?? null)} />
        </div>
        <Field label="Título">{(id) => <Input id={id} required maxLength={200} value={form.title} onChange={set('title')} />}</Field>
        <Field label="Tipo">
          {(id) => (
            <Select id={id} value={form.docType} onChange={set('docType')}>
              {docTypes.map((t) => <option key={t} value={t}>{TYPES[t] ?? t}</option>)}
            </Select>
          )}
        </Field>
        <fieldset className="grid gap-4 sm:grid-cols-3 md:col-span-2">
          <legend className="mb-2 text-sm font-medium">A qué equipo aplica</legend>
          {SCOPE.map(([k, l]) => (
            <Field key={k} label={l}>{(id) => <Input id={id} maxLength={80} value={form[k]} onChange={set(k)} />}</Field>
          ))}
          <p className="text-xs text-muted sm:col-span-3">Un campo vacío significa «cualquiera». Rellena el más concreto que corresponda: la serie para un manual de serie, el modelo para uno de modelo.</p>
        </fieldset>
        <Field label="Versión">{(id) => <Input id={id} maxLength={40} value={form.version} onChange={set('version')} />}</Field>
        <Field label="Idioma" hint="Código de dos letras.">{(id) => <Input id={id} maxLength={2} pattern="[a-z]{2}" required value={form.language} onChange={set('language')} />}</Field>
        <div className="md:col-span-2">
          <Button type="submit" variant="primary" icon={FileUp} busy={busy} disabled={!file}>Subir documento</Button>
        </div>
      </form>
    </Panel>
  );
}

export default function Knowledge() {
  const toast = useToast();
  const [data, setData] = useState(null);
  const [off, setOff] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState(null);
  const [action, setAction] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api.get('/knowledge').then((r) => setData(r.data), (e) => (statusOf(e) === 404 ? setOff(true) : setError(errorMessage(e)))), []);
  useEffect(() => {
    load();
  }, [load]);

  async function showText(doc) {
    try {
      setPreview({ doc, passages: (await api.get('/knowledge/preview', { params: { id: doc.id } })).data.passages });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }
  async function run() {
    setBusy(true);
    try {
      await api.post(`/knowledge/${action.kind}`, { id: action.doc.id });
      toast.ok(action.kind === 'approve' ? 'Documento aprobado.' : 'Documento retirado.');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
      setAction(null);
      await load(); // also after a refusal (409): another administrator may have changed it
    }
  }

  if (off) return (<><PageHeader title="Conocimiento" /><Panel><Empty title="La base de conocimiento no está activada">Actívala con RAG_ENABLED=true y reinicia Praxon. Los pasos están en docs/rag.md.</Empty></Panel></>);
  if (error) return <p role="alert" className="text-alert">{error}</p>;
  if (!data) return <Loading />;

  return (
    <>
      <PageHeader title="Conocimiento">Documentación técnica que Praxon consulta para responder sobre un equipo concreto. Un documento solo se usa cuando lo apruebas, y solo para los equipos a los que aplica.</PageHeader>
      <div className="grid gap-5">
        <Upload docTypes={data.docTypes} onDone={load} />
        <Panel title="Documentos">
          {data.documents.length === 0 ? (
            <Empty title="Todavía no hay documentos">Sube el primer manual con el formulario de arriba.</Empty>
          ) : (
            <ul className="divide-y divide-line/60">
              {data.documents.map((d) => {
                const [label, tone] = STATUS[d.status] ?? [d.status, 'off'];
                return (
                  <li key={d.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
                    <div className="min-w-0 flex-1 basis-64">
                      <p className="font-medium">{d.title}</p>
                      <p className="text-sm text-muted">{TYPES[d.docType] ?? d.docType}{d.version ? `, versión ${d.version}` : ''}. Aplica a {scopeText(d.scope) || 'todos los equipos'}.</p>
                    </div>
                    <Pill tone={tone}>{label}</Pill>
                    <div className="flex gap-2">
                      <Button icon={Eye} onClick={() => showText(d)}>Ver texto</Button>
                      {d.status === 'draft' && <Button variant="primary" icon={Check} onClick={() => setAction({ kind: 'approve', doc: d })}>Aprobar</Button>}
                      {d.status === 'approved' && <Button icon={Archive} onClick={() => setAction({ kind: 'supersede', doc: d })}>Retirar</Button>}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
        {preview && (
          <Panel title={`Texto extraído: ${preview.doc.title}`} action={<Button onClick={() => setPreview(null)}>Cerrar</Button>}>
            <p className="mb-3 text-xs text-muted">Primeros fragmentos, como los verá Praxon. Comprueba que el texto se ha leído bien antes de aprobar.</p>
            <pre className="max-h-96 overflow-auto whitespace-pre-wrap font-mono text-xs leading-relaxed text-ink/90">{preview.passages.join('\n\n———\n\n')}</pre>
          </Panel>
        )}
      </div>
      <Modal open={Boolean(action)} title={action?.kind === 'approve' ? 'Aprobar documento' : 'Retirar documento'} onClose={() => setAction(null)} actions={<><Button onClick={() => setAction(null)}>Cancelar</Button><Button variant="primary" busy={busy} onClick={run}>{action?.kind === 'approve' ? 'Aprobar' : 'Retirar'}</Button></>}>
        {action?.kind === 'approve' ? `Praxon empezará a usar «${action?.doc.title}» para ${scopeText(action?.doc.scope ?? {})}.` : `Praxon dejará de usar «${action?.doc.title}». No se puede volver a aprobar.`}
      </Modal>
    </>
  );
}
