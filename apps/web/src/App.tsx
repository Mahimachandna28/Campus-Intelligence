import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { AnimatePresence } from 'motion/react'
import Landing from './pages/Landing'
import Login from './pages/Login'
import AcceptInvite from './pages/AcceptInvite'
import Shell from './app/Shell'
import Overview from './app/Overview'
import AdminPage from './app/admin/AdminPage'
import SetupPage from './app/setup/SetupPage'
import BoardPage from './app/admissions/BoardPage'
import ApplicationPage from './app/admissions/ApplicationPage'
import ApplyPage from './pages/ApplyPage'
import FinancePage from './app/finance/FinancePage'
import FacultyPage from './app/faculty/FacultyPage'
import TimetablePage from './app/timetable/TimetablePage'
import ParentsPage from './app/parents/ParentsPage'
import CampusPage from './app/campus/CampusPage'
import PoliciesPage from './app/policies/PoliciesPage'
import PlacementPage from './app/placement/PlacementPage'
import { Cursor } from './components/fx/Cursor'
import { Grain } from './components/fx/Grain'
import { SessionProvider } from './lib/session'

function Routed() {
  const loc = useLocation()
  const top = loc.pathname.startsWith('/app') ? 'app' : loc.pathname
  return (
    <AnimatePresence mode="wait">
      <Routes location={loc} key={top}>
        <Route path="/" element={<Landing />} />
        <Route path="/login" element={<Login />} />
        <Route path="/accept/:token" element={<AcceptInvite />} />
        <Route path="/apply/:org" element={<ApplyPage />} />
        <Route path="/app" element={<Shell />}>
          <Route index element={<Overview />} />
          <Route path="admin" element={<AdminPage />} />
          <Route path="setup" element={<SetupPage />} />
          <Route path="admissions" element={<BoardPage />} />
          <Route path="admissions/:no" element={<ApplicationPage />} />
          <Route path="finance" element={<FinancePage />} />
          <Route path="faculty" element={<FacultyPage />} />
          <Route path="timetable" element={<TimetablePage />} />
          <Route path="parents" element={<ParentsPage />} />
          <Route path="campus" element={<CampusPage />} />
          <Route path="policies" element={<PoliciesPage />} />
          <Route path="placement" element={<PlacementPage />} />
          <Route path="*" element={<Navigate to="/app" replace />} />
        </Route>
      </Routes>
    </AnimatePresence>
  )
}

export default function App() {
  return (
    <SessionProvider>
      <BrowserRouter>
        <Grain />
        <Cursor />
        <Routed />
      </BrowserRouter>
    </SessionProvider>
  )
}
