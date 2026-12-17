import { Link, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth.jsx';
import Shell from './Shell.jsx';
import { Empty, Loading } from './ui.jsx';
import Admins from './pages/Admins.jsx';
import Agents from './pages/Agents.jsx';
import Audit from './pages/Audit.jsx';
import Chat from './pages/Chat.jsx';
import PanelPage from './pages/PanelPage.jsx';
import Usage from './pages/Usage.jsx';
import Work from './pages/Work.jsx';
import Dashboard from './pages/Dashboard.jsx';
import Knowledge from './pages/Knowledge.jsx';
import MapPage from './pages/Map.jsx';
import Login from './pages/Login.jsx';
import Tools from './pages/Tools.jsx';

export default function App() {
  const { status } = useAuth();
  if (status === 'loading') return <div className="grid min-h-screen place-items-center"><Loading label="Comprobando la sesión" /></div>;
  if (status === 'out') return <Login />;
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<Dashboard />} />
        <Route path="asistente" element={<Chat />} />
        <Route path="hoy" element={<PanelPage panel="hoy" title="Hoy" intro="Lo que requiere tu atención ahora." />} />
        <Route path="trabajo" element={<Work />} />
        <Route path="agentes" element={<Agents />} />
        <Route path="consumos" element={<Usage />} />
        <Route path="moviles" element={<PanelPage panel="devices" title="Móviles" intro="Dispositivos emparejados con Praxon. Puedes revocar el acceso de uno." />} />
        <Route path="memoria" element={<PanelPage panel="memoria" title="Memoria" intro="Lo que Praxon recuerda. Puedes revisar y olvidar." />} />
        <Route path="administradores" element={<Admins />} />
        <Route path="mapa" element={<MapPage />} />
        <Route path="auditoria" element={<Audit />} />
        <Route path="herramientas" element={<Tools />} />
        <Route path="conocimiento" element={<Knowledge />} />
        <Route path="*" element={<Empty title="Esta página no existe"><Link to="/" className="text-accent underline">Volver a Estado</Link></Empty>} />
      </Route>
    </Routes>
  );
}
