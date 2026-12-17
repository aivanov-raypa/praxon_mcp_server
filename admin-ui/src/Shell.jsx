import { useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { LogOut } from 'lucide-react';
import logo from './assets/raypa-logo.png';
import PraxonIcon from './PraxonIcon.jsx';
import PraxonOrb from './PraxonOrb.jsx';
import { ChatProvider } from './chat-context.jsx';
import { useAuth } from './auth.jsx';
import { StatusProvider, useStatus } from './status.jsx';
import Bell from './Bell.jsx';

/** The app's own Material icons (res/drawable/ic_nav_*.xml), same paths, filled with the current colour. */
const icon = (d) => (props) => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden {...props}>
    <path d={d} />
  </svg>
);
const IconStatus = icon('M20,13H4c-0.55,0 -1,0.45 -1,1v6c0,0.55 0.45,1 1,1h16c0.55,0 1,-0.45 1,-1v-6c0,-0.55 -0.45,-1 -1,-1zM7,19c-1.1,0 -2,-0.9 -2,-2s0.9,-2 2,-2 2,0.9 2,2 -0.9,2 -2,2zM20,3H4c-0.55,0 -1,0.45 -1,1v6c0,0.55 0.45,1 1,1h16c0.55,0 1,-0.45 1,-1V4c0,-0.55 -0.45,-1 -1,-1zM7,9c-1.1,0 -2,-0.9 -2,-2s0.9,-2 2,-2 2,0.9 2,2 -0.9,2 -2,2z');
const IconAudit = icon('M13,3c-4.97,0 -9,4.03 -9,9H1l3.89,3.89 0.07,0.14L9,12H6c0,-3.87 3.13,-7 7,-7s7,3.13 7,7 -3.13,7 -7,7c-1.93,0 -3.68,-0.79 -4.94,-2.06l-1.42,1.42C8.27,19.99 10.51,21 13,21c4.97,0 9,-4.03 9,-9s-4.03,-9 -9,-9zM12,8v5l4.28,2.54 0.72,-1.21 -3.5,-2.08V8H12z');
const IconTools = icon('M22.7,19l-9.1,-9.1c0.9,-2.3 0.4,-5 -1.5,-6.9 -2,-2 -5,-2.4 -7.4,-1.3L9,6 6,9 1.6,4.7C0.4,7.1 0.9,10.1 2.9,12.1c1.9,1.9 4.6,2.4 6.9,1.5l9.1,9.1c0.4,0.4 1,0.4 1.4,0l2.3,-2.3c0.5,-0.4 0.5,-1.1 0.1,-1.4z');
const IconMap = icon('M20.5,3l-0.16,0.03L15,5.1 9,3 3.36,4.9c-0.21,0.07 -0.36,0.25 -0.36,0.48V20.5c0,0.28 0.22,0.5 0.5,0.5l0.16,-0.03L9,18.9l6,2.1 5.64,-1.9c0.21,-0.07 0.36,-0.25 0.36,-0.48V3.5c0,-0.28 -0.22,-0.5 -0.5,-0.5zM15,19l-6,-2.11V5l6,2.11V19z');
const IconMemory = icon('M15,9H9v6h6V9zM13,13h-2v-2h2v2zM21,11V9h-2V7c0,-1.1 -0.9,-2 -2,-2h-2V3h-2v2h-2V3H9v2H7c-1.1,0 -2,0.9 -2,2v2H3v2h2v2H3v2h2v2c0,1.1 0.9,2 2,2h2v2h2v-2h2v2h2v-2h2c1.1,0 2,-0.9 2,-2v-2h2v-2h-2v-2h2zM17,17H7V7h10V17z');

const IconKnowledge = icon('M18,2H6c-1.1,0 -2,0.9 -2,2v16c0,1.1 0.9,2 2,2h12c1.1,0 2,-0.9 2,-2V4c0,-1.1 -0.9,-2 -2,-2zM6,4h5v8l-2.5,-1.5L6,12V4z');
/** The assistant's entry is Praxon's small live sphere (see PraxonOrb). */
const IconAssistant = ({ className }) => <PraxonOrb className={className} />;
const IconToday = icon('M19,3h-1V1h-2v2H8V1H6v2H5C3.89,3 3.01,3.9 3.01,5L3,19c0,1.1 0.89,2 2,2h14c1.1,0 2,-0.9 2,-2V5C21,3.9 20.1,3 19,3zM19,19H5V8h14V19z');
const IconWork = icon('M4,5h16v3H4z M4,10.5h16v3H4z M4,16h10v3H4z');
const IconAgents = icon('M4,6.5l1.5,-1.5l6,6l-6,6l-1.5,-1.5l4.5,-4.5z M12,16h8v2h-8z');
const IconUsage = icon('M4,19h16v1.5H4z M5,11h2.5v7H5z M10.75,6h2.5v12h-2.5z M16.5,9h2.5v9h-2.5z');
const IconDevices = icon('M17,1.01L7,1c-1.1,0 -2,0.9 -2,2v18c0,1.1 0.9,2 2,2h10c1.1,0 2,-0.9 2,-2V3c0,-1.1 -0.9,-1.99 -2,-1.99zM17,19H7V5h10v14z');
const IconAdmins = icon('M16,11c1.66,0 2.99,-1.34 2.99,-3S17.66,5 16,5c-1.66,0 -3,1.34 -3,3s1.34,3 3,3zM8,11c1.66,0 2.99,-1.34 2.99,-3S9.66,5 8,5C6.34,5 5,6.34 5,8s1.34,3 3,3zM8,13c-2.33,0 -7,1.17 -7,3.5V19h14v-2.5c0,-2.33 -4.67,-3.5 -7,-3.5zM16,13c-0.29,0 -0.62,0.02 -0.97,0.05 1.16,0.84 1.97,1.97 1.97,3.45V19h6v-2.5c0,-2.33 -4.67,-3.5 -7,-3.5z');

const NAV = [
  { to: '/asistente', label: 'Asistente', icon: IconAssistant, big: true },
  { to: '/hoy', label: 'Hoy', icon: IconToday },
  { to: '/trabajo', label: 'Trabajo', icon: IconWork },
  { to: '/agentes', label: 'Agentes', icon: IconAgents },
  { to: '/consumos', label: 'Consumos', icon: IconUsage },
  { to: '/auditoria', label: 'Auditoría', icon: IconAudit },
  { to: '/mapa', label: 'Mapa', icon: IconMap },
  { to: '/moviles', label: 'Móviles', icon: IconDevices },
  { to: '/herramientas', label: 'Herramientas', icon: IconTools, badge: (status) => status?.tools?.disabled ?? 0 },
  { to: '/conocimiento', label: 'Conocimiento', icon: IconKnowledge },
  { to: '/memoria', label: 'Memoria', icon: IconMemory },
  { to: '/', label: 'Estado', icon: IconStatus, end: true },
  { to: '/administradores', label: 'Admins', icon: IconAdmins },
];

const item = 'group relative flex w-16 flex-col items-center rounded-[14px] px-0.5 py-3 transition-all duration-200 ease-out active:translate-y-px';

/**
 * The app's side menu (SideNav): a floating rail with a translucent graphite background, a thin bone outline and rounded
 * corners. The selected section is filled in bone at 10 %. The badge counts what needs attention (tools switched off).
 */
function Rail() {
  const { user, logout } = useAuth();
  const { data } = useStatus();
  // The names are hidden; each one appears beside its icon on hover or keyboard focus. It is drawn outside the menu because the menu scrolls and would clip it.
  const [tip, setTip] = useState(null);
  const show = (label) => (e) => {
    const box = e.currentTarget.getBoundingClientRect();
    setTip({ label, top: box.top + box.height / 2, left: box.right + 10 });
  };
  const hide = () => setTip(null);
  // A touch screen has no hover: its emulated mouse events would leave the name stuck beside the icon, so they are ignored.
  const mouse = (fn) => (e) => (e.pointerType === 'touch' ? undefined : fn(e));
  const tipProps = (label) => ({ onPointerEnter: mouse(show(label)), onPointerLeave: hide, onFocus: show(label), onBlur: hide });
  return (
    <>
    <nav aria-label="Secciones" className="sticky top-[4.25rem] m-3 flex h-[calc(100vh-5.5rem)] shrink-0 flex-col items-center overflow-y-auto rounded-[20px] border border-accent/15 bg-deep/60 p-2 backdrop-blur [scrollbar-width:none]">
      {NAV.map(({ to, label, icon: Icon, end, badge, big }) => {
        const count = badge?.(data) ?? 0;
        return (
          <NavLink key={to} to={to} end={end} {...tipProps(label)} className={({ isActive }) => `${item} mb-0.5 ${isActive ? 'bg-accent/10 text-accent before:absolute before:top-2.5 before:bottom-2.5 before:-left-2 before:w-0.5 before:rounded-full before:bg-warn before:shadow-[0_0_8px_var(--color-warn)]' : 'text-muted before:absolute before:top-1/2 before:-left-2 before:h-0 before:w-0.5 before:-translate-y-1/2 before:rounded-full before:bg-warn/80 before:transition-[height] before:duration-200 hover:bg-accent/5 hover:text-ink hover:shadow-[0_0_16px_rgb(232_228_218/0.07)] hover:before:h-6'}`}>
            <Icon className={`${big ? 'pointer-events-none -my-3 size-20' : 'size-6'} transition-[translate,filter] duration-200 ease-out group-hover:-translate-y-0.5 ${big ? '' : 'group-hover:drop-shadow-[0_0_5px_rgb(232_228_218/0.4)]'}`} />
            <span className="sr-only">{label}</span>
            {count > 0 && (
              <span className="absolute top-2.5 right-2 grid h-4 min-w-4 place-items-center rounded-full bg-warn px-1 text-[0.5625rem] text-deep" role="img" aria-label={`${count} desactivadas`}>
                {count > 99 ? '99+' : count}
              </span>
            )}
          </NavLink>
        );
      })}
      <button type="button" onClick={logout} aria-label={`Cerrar sesión de ${user.email}`} {...tipProps('Salir')} className={`${item} mt-auto text-muted hover:bg-accent/5 hover:text-ink`}>
        <LogOut className="size-6 transition-[translate] duration-200 ease-out group-hover:translate-x-0.5" strokeWidth={1.5} aria-hidden />
        <span className="sr-only">Salir</span>
      </button>
    </nav>
    {tip && (
      <span aria-hidden data-rail-tip style={{ top: tip.top, left: tip.left }} className="pointer-events-none fixed z-50 -translate-y-1/2 animate-tip rounded-[3px] border border-line bg-panel px-3 py-1.5 font-mono text-[0.6875rem] tracking-[0.12em] whitespace-nowrap text-ink uppercase shadow-lg">
        {tip.label}
      </span>
    )}
    </>
  );
}

/** Praxon's state, always visible: it is the first thing an administrator needs to know. */
function LiveState() {
  const { data, error } = useStatus();
  if (!data) return error ? <span className="label text-alert">● Sin conexión con Praxon</span> : null;
  if (error) return <span className="label text-alert">● Sin conexión: estado no actualizado</span>;
  return data.pause ? <span className="label text-warn">● Praxon en pausa</span> : <span className="label text-ok">● Praxon en marcha</span>;
}

/** Top bar: the RAYPA logo and Praxon's name on the left; Praxon's state and who is signed in on the right. */
function TopBar() {
  const { user } = useAuth();
  return (
    <header className="sticky top-0 z-30 flex h-14 items-center gap-4 border-b border-line bg-deep/80 px-4 backdrop-blur md:px-6">
      <span aria-hidden className="pointer-events-none absolute inset-x-0 -bottom-px h-px bg-gradient-to-r from-warn/70 via-warn/10 to-transparent" />
      <img src={logo} alt="RAYPA" className="h-5 w-auto" />
      <span className="h-5 w-px bg-line" aria-hidden />
      <PraxonIcon className="size-6" />
      <span className="label !text-ink">Praxon</span>
      <div className="ml-auto flex items-center gap-4">
        <LiveState />
        <Bell />
        <span className="hidden max-w-56 truncate text-xs text-muted sm:block" title={user.email}>
          {user.email}
        </span>
      </div>
    </header>
  );
}

function ShellLayout() {
  return (
    <div className="backdrop-grid min-h-screen">
      <TopBar />
      <div className="flex">
        <Rail />
        <main tabIndex={-1} className="min-w-0 flex-1 px-4 py-6 pb-10 outline-none md:px-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

export default function Shell() {
  return (
    <StatusProvider>
      <ChatProvider>
        <ShellLayout />
      </ChatProvider>
    </StatusProvider>
  );
}
