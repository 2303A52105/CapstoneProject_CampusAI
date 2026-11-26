import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth/AuthContext';
import { LiveProvider } from './realtime/LiveProvider';
import Layout from './components/Layout';
import { Spinner } from './components/ui';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
const DigitalTwin = lazy(() => import('./pages/DigitalTwin')); // three.js is heavy: load on demand
import Buildings from './pages/Buildings';
import BuildingDetail from './pages/BuildingDetail';
import Predictions from './pages/Predictions';
import Anomalies from './pages/Anomalies';
import Recommendations from './pages/Recommendations';
import Simulator from './pages/Simulator';
import Resources from './pages/Resources';
import Reports from './pages/Reports';
import Settings from './pages/Settings';

export default function App() {
  const { user, loading } = useAuth();
  if (loading) return <Spinner label="Checking session..." />;
  if (!user) {
    return (
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }
  return (
    <LiveProvider>
      <Routes>
        <Route element={<Layout />}>
          <Route path="/dashboard" element={<Dashboard />} />
          <Route path="/digital-twin" element={<Suspense fallback={<Spinner label="Loading 3D view..." />}><DigitalTwin /></Suspense>} />
          <Route path="/buildings" element={<Buildings />} />
          <Route path="/buildings/:id" element={<BuildingDetail />} />
          <Route path="/predictions" element={<Predictions />} />
          <Route path="/anomalies" element={<Anomalies />} />
          <Route path="/recommendations" element={<Recommendations />} />
          <Route path="/simulator" element={<Simulator />} />
          <Route path="/resources" element={<Resources />} />
          <Route path="/reports" element={<Reports />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/login" element={<Navigate to="/dashboard" replace />} />
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Route>
      </Routes>
    </LiveProvider>
  );
}
