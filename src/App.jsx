import React from "react";
import {
  BrowserRouter,
  Routes,
  Route,
  Navigate,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { useIsMobile } from "./hooks/useIsMobile";

import ProtectedRoute from "./components/auth/ProtectedRoute.jsx";
import { AuthProvider, useAuth } from "./context/AuthContext.jsx";
import { getToken, getAdminToken } from "./services/authService.js";
import { GamificationProvider } from "./context/GamificationContext.jsx";
import { GamificationToasts } from "./services/gamification/Gamificationpanel.jsx";
// Pages
// Perf (bundle-split): ONLY LandingPage ("/") is statically imported — it is
// the entry route and must paint fast. Every other route is React.lazy so the
// 7.5MB index chunk splits into per-route chunks that load on demand.
// Verified: vite build chunk list + boot/run probes.
import LandingPage from "./pages/LandingPage.jsx";
const UserLoginPage = React.lazy(() => import("./pages/auth/UserLoginPage.jsx"));
const UserSignupPage = React.lazy(() => import("./pages/auth/UserSignupPage.jsx"));
const ReactivationPage = React.lazy(() => import("./pages/auth/ReactivationPage.jsx"));

const RoleSelectPage = React.lazy(() => import("./pages/RoleSelectPage.jsx"));
const ProjectTheoryPage = React.lazy(() => import("./pages/ProjectTheoryPage.jsx"));
const ProjectQuizPage = React.lazy(() => import("./pages/ProjectQuizPage.jsx"));
const ProjectComponentUnlockPage = React.lazy(() => import("./pages/ProjectComponentUnlockPage.jsx"));
const TeacherProjectContentEditor = React.lazy(() => import("./pages/teacher/TeacherProjectContentEditor.jsx"));
const TeacherProjectBankPage = React.lazy(() => import("./pages/teacher/TeacherProjectBankPage.jsx"));
// Lazy-loaded routes to drastically improve LCP
const ExamplesPage = React.lazy(() => import("./pages/ExamplesPage.jsx"));
const SigninPage = React.lazy(() => import("./pages/auth/SigninPage.jsx"));
const SignupPage = React.lazy(() => import("./pages/auth/SignupPage.jsx"));
const ForgotPasswordPage = React.lazy(() => import("./pages/auth/ForgotPasswordPage.jsx"));
const ResetPasswordPage = React.lazy(() => import("./pages/auth/ResetPasswordPage.jsx"));
const AuthSuccess = React.lazy(() => import("./pages/auth/AuthSuccess.jsx"));
const UserDashboard = React.lazy(() => import("./pages/user/UserDashboard.jsx"));
const UserProfilePage = React.lazy(() => import("./pages/user/UserProfilePage.jsx"));
const StudentDashboard = React.lazy(() => import("./pages/student/StudentDashboard.jsx"));
const StudentProfilePage = React.lazy(() => import("./pages/student/StudentProfilePage.jsx"));
const TeacherDashboard = React.lazy(() => import("./pages/teacher/TeacherDashboard.jsx"));
const TeacherProfilePage = React.lazy(() => import("./pages/teacher/TeacherProfilePage.jsx"));
const TeacherClassDetailPage = React.lazy(() => import("./pages/teacher/TeacherClassDetailPage.jsx"));
const StudentClassDetailPage = React.lazy(() => import("./pages/student/StudentClassDetailPage.jsx"));

const SimulatorPage = React.lazy(
  () => import("./pages/simulationpage/SimulatorPage.jsx"),
);
// Lazy for all heavy pages (bundle-split perf); develop's new creator page
// joins the same lazy group.
const AdminPage = React.lazy(() => import("./pages/admin/AdminPage.jsx"));
const AdminLoginPage = React.lazy(() => import("./pages/admin/AdminLoginPage.jsx"));
const AdminLandingPage = React.lazy(() => import("./pages/admin/AdminLandingPage.jsx"));
const InstituteLoginPage = React.lazy(() => import("./pages/institute/InstituteLoginPage.jsx"));
const InstituteDashboardPage = React.lazy(() => import("./pages/institute/InstituteDashboardPage.jsx"));
const ProjectAssessmentPage = React.lazy(() => import("./pages/ProjectAssessmentPage.jsx"));
const ProjectsGallery = React.lazy(() => import("./pages/ProjectsGallery.jsx"));
const ComponentsPage = React.lazy(() => import("./pages/ComponentsPage.jsx"));
const ComponentEditorPage = React.lazy(() => import("./pages/ComponentEditorPage.jsx"));
const AdventureMapPage = React.lazy(() => import("./pages/AdventureMapPage.jsx"));
const AdventureCreatorPage = React.lazy(
  () => import("./pages/adventure/AdventureCreatorPage.jsx")
);
const ProjectGuidePage = React.lazy(
  () => import("./pages/ProjectGuidePage.jsx"),
);
const ExploreCommunity = React.lazy(() => import("./pages/ExploreCommunity.jsx"));
const GuidedSimulatorPage = React.lazy(
  () => import("./pages/GuidedSimulatorPage.jsx"),
);
const ComponentLab = React.lazy(() => import("./pages/simulationpage/ComponentLab.jsx"));
const GradingPage = React.lazy(() => import("./pages/GradingPage.jsx"));
const MaintenancePage = React.lazy(() => import("./pages/MaintenancePage.jsx"));
const ReportPage = React.lazy(() => import("./pages/ReportPage.jsx"));
const AboutUsNew = React.lazy(() => import("./pages/AboutUsNewPage.jsx"));
const ContributorsPage = React.lazy(() => import("./pages/ContributorsPage.jsx"));
const AnalyticsPage = React.lazy(() => import("./pages/AnalyticsPage.jsx"));
const ComponentStatusPage = React.lazy(() => import("./pages/ComponentStatusPage.jsx"));
const BugTrackerPage = React.lazy(() => import("./pages/BugTrackerPage.jsx"));
const FeedbackReviewsPage = React.lazy(() => import("./pages/FeedbackReviewsPage.jsx"));
const CertificateVerifyPage = React.lazy(() => import("./pages/CertificateVerifyPage.jsx"));
const CertificationsPage = React.lazy(() => import("./pages/CertificationsPage.jsx"));
import VisitorTracker from "./components/VisitorTracker.jsx";
import BetaBanner from "./components/BetaBanner.jsx";
import VersionWatcher from "./components/VersionWatcher.jsx";
import NetworkStatusBanner from "./components/NetworkStatusBanner.jsx";
import ThemeToggleSlider from "./components/ThemeToggleSlider.jsx";

import { fetchMaintenanceStatus } from "./services/simulatorService.js";
import axios from "axios";

const ResponsiveSimulatorRoute = ({ desktopElement, mobileElement }) => {
  // Converged simulator: ONE page (desktopElement) adapts internally to
  // the window class (compact one-pane + bottom nav, medium docked
  // panel, expanded full layout). Legacy /mobile-simulator URLs redirect
  // to /simulator regardless of width. mobileElement is retained only
  // as an unused prop for call-site compatibility.
  const location = useLocation();

  // If embedded in an iframe (e.g. Project Guide canvas), always render desktopElement without redirect
  const searchParams = new URLSearchParams(location.search);
  if (searchParams.get("canvas-only") === "1") {
    return desktopElement;
  }

  if (location.pathname.startsWith("/mobile-simulator")) {
    const rest = location.pathname.slice("/mobile-simulator".length);
    return <Navigate to={`/simulator${rest}${location.search}`} replace />;
  }

  return desktopElement;
};

const MaintenanceGuard = ({ children }) => {
  const [maintenance, setMaintenance] = React.useState(false);
  const [checking, setChecking] = React.useState(true);
  const [sessionExpiredNotice, setSessionExpiredNotice] = React.useState(false);
  const sessionNoticeTimerRef = React.useRef(null);
  const location = useLocation();
  const isAdminPath = location.pathname.startsWith("/admin");

  const { logout, adminLogout } = useAuth();
  const navigate = useNavigate();

  React.useEffect(() => {
    let isMounted = true;
    const check = async () => {
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        if (isMounted) {
          setMaintenance(false);
          setChecking(false);
        }
        return;
      }
      const isMaint = await fetchMaintenanceStatus();
      if (isMounted) {
        setMaintenance(isMaint);
        setChecking(false);
      }
    };

    check();
    const interval = setInterval(check, 30000); // Check every 30s

    const handleSessionExpired = (reqUrl, status, rawMessage) => {
      if (status !== 401 || !String(reqUrl || "").includes("/api")) return;
      const currentPath = window.location.pathname || "/";
      const isAdm = currentPath.startsWith("/admin");
      const isInstitute = currentPath.startsWith("/institute");
      const isAuthPage =
        currentPath === "/login" ||
        currentPath === "/admin/login" ||
        currentPath === "/institute" ||
        currentPath === "/institute/login" ||
        currentPath === "/signin" ||
        currentPath === "/signup";
      const hasStoredToken = Boolean(isAdm ? getAdminToken() : getToken());
      const message = String(rawMessage || "").toLowerCase();

      if (
        !isAuthPage &&
        hasStoredToken &&
        (message.includes("expired") ||
          message.includes("invalid") ||
          message.includes("no token") ||
          message.includes("unauthorized"))
      ) {
        if (isMounted) {
          if (isAdm) adminLogout();
          else logout();

          if (!window.__sessionExpiredAlertShown) {
            window.__sessionExpiredAlertShown = true;
            alert("Your session has expired. Please log in again.");
            setTimeout(() => { window.__sessionExpiredAlertShown = false; }, 3000);
          }
          navigate(isAdm ? "/admin/login" : isInstitute ? "/institute/login" : "/login");
        }
      }
    };

    const originalFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await originalFetch(input, init);
      if (response.status === 401) {
        const reqUrl = typeof input === "string" ? input : input?.url || "";
        if (reqUrl.includes("/api")) {
          try {
            const cloned = response.clone();
            const data = await cloned.json().catch(() => ({}));
            handleSessionExpired(reqUrl, 401, data?.message || data?.error || "unauthorized");
          } catch {
            handleSessionExpired(reqUrl, 401, "unauthorized");
          }
        }
      }
      return response;
    };

    const interceptor = axios.interceptors.response.use(
      (response) => response,
      (error) => {
        const reqUrl = error.config?.url || "";

        if (error.response?.status === 401 && reqUrl.includes("/api")) {
          handleSessionExpired(
            reqUrl,
            401,
            error.response.data?.message || error.response.data?.error || ""
          );
        } else if (error.response?.status === 503) {
          // Only trigger maintenance mode when the backend explicitly returns
          // a maintenance payload (never on slow network / gateway 503 / offline).
          const isExplicitMaintenance =
            error.response?.data?.enabled === true ||
            error.response?.data?.maintenance === true;
          if (isMounted && reqUrl.includes("/api") && isExplicitMaintenance) {
            setMaintenance(true);
          }
        }
        return Promise.reject(error);
      },
    );

    return () => {
      isMounted = false;
      clearInterval(interval);
      if (sessionNoticeTimerRef.current) {
        clearTimeout(sessionNoticeTimerRef.current);
      }
      window.fetch = originalFetch;
      axios.interceptors.response.eject(interceptor);
    };
  }, []);

  if (maintenance && !isAdminPath) {
    return <MaintenancePage />;
  }

  return (
    <>
      {sessionExpiredNotice && (
        <div
          role="alert"
          aria-live="assertive"
          data-testid="session-expired-toast"
          style={{
            position: "fixed",
            top: "16px",
            left: "50%",
            transform: "translateX(-50%)",
            zIndex: 10000,
            display: "flex",
            alignItems: "center",
            gap: "12px",
            padding: "10px 16px",
            borderRadius: "10px",
            background: "#1e293b",
            color: "#f8fafc",
            border: "1px solid #f59e0b",
            boxShadow: "0 10px 25px rgba(0, 0, 0, 0.35)",
            fontSize: "13.5px",
            fontWeight: 500,
          }}
        >
          <span>Your session has expired. Please log in again.</span>
          <button
            type="button"
            aria-label="Dismiss session expired notice"
            onClick={() => setSessionExpiredNotice(false)}
            style={{
              background: "transparent",
              border: "none",
              color: "#94a3b8",
              cursor: "pointer",
              fontSize: "16px",
              lineHeight: 1,
              padding: "0 2px",
            }}
          >
            ×
          </button>
        </div>
      )}
      {children}
    </>
  );
};

function ThemeToggleButton() {
  const location = useLocation();
  const [isMobile, setIsMobile] = React.useState(() => window.innerWidth <= 768);

  React.useEffect(() => {
    const handleResize = () => setIsMobile(window.innerWidth <= 768);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Hide on simulator or pages that already have the top navbar theme toggle
  const hasNavbarToggle =
    location.pathname === '/' ||
    location.pathname === '/about' ||
    location.pathname === '/contributors' ||
    location.pathname === '/components-status' ||
    location.pathname === '/status' ||
    location.pathname === '/bugs' ||
    location.pathname === '/feedback' ||
    location.pathname === '/review' ||
    location.pathname === '/reviews' ||
    location.pathname === '/examples';

  const isSimulator =
    location.pathname === '/simulator' ||
    location.pathname.startsWith('/simulator/') ||
    location.pathname === '/mobile-simulator' ||
    location.pathname.startsWith('/mobile-simulator/') ||
    location.pathname.includes('/demo') ||
    location.pathname.includes('/guided');

  const isAuthPage =
    location.pathname.startsWith('/classroom/sign') ||
    location.pathname === '/login' ||
    location.pathname === '/institute' ||
    location.pathname === '/institute/login' ||
    location.pathname === '/signup' ||
    location.pathname === '/user/signup' ||
    location.pathname === '/forgot-password' ||
    location.pathname.startsWith('/reset-password');

  if (isSimulator || hasNavbarToggle || isAuthPage) return null;

  return (
    <div
      style={{
        position: 'fixed',
        bottom: isMobile ? '84px' : '24px',
        right: '24px',
        zIndex: 9999,
        filter: 'drop-shadow(0 6px 18px rgba(0,0,0,0.28))',
      }}
    >
      <ThemeToggleSlider size="md" />
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <VisitorTracker>
        <AuthProvider>
          <GamificationProvider>
            <MaintenanceGuard>
              {/* Beta development notice banner */}
              <BetaBanner />
              {/* Production version watcher & auto-update */}
              <VersionWatcher />
              {/* Global toast notifications (level-up, badge earned, XP) */}
              <GamificationToasts />
              <ThemeToggleButton />

              <React.Suspense
                fallback={
                  <div
                    style={{
                      height: "100vh",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <div className="loader"></div>
                  </div>
                }
              >
                <Routes>
                  {/* Public Routes */}
                  <Route path="/" element={<LandingPage />} />
                  <Route path="/about" element={<AboutUsNew />} />
                  <Route path="/contributors" element={<ContributorsPage />} />
                  <Route path="/components-status" element={<ComponentStatusPage />} />
                  <Route path="/status" element={<Navigate to="/components-status" replace />} />
                  <Route path="/bugs" element={<BugTrackerPage />} />
                  <Route path="/feedback" element={<FeedbackReviewsPage />} />
                  <Route path="/review" element={<Navigate to="/feedback" replace />} />
                  <Route path="/reviews" element={<Navigate to="/feedback" replace />} />
                  <Route path="/examples" element={<ExamplesPage />} />
                  <Route path="/analytics" element={<AnalyticsPage />} />
                  <Route path="/report" element={<ReportPage />} />
                  <Route path="/login" element={<UserLoginPage />} />
                  <Route path="/signup" element={<UserSignupPage />} />
                  <Route path="/user/signup" element={<UserSignupPage />} />
                  <Route path="/reactivate" element={<ReactivationPage />} />
                  <Route
                    path="/signin"
                    element={<Navigate to="/classroom/signin" replace />}
                  />
                  <Route
                    path="/classroom/signin"
                    element={<SigninPage />}
                  />
                  <Route
                    path="/classroom/signup"
                    element={<SignupPage />}
                  />
                  <Route
                    path="/forgot-password"
                    element={<ForgotPasswordPage />}
                  />
                  <Route
                    path="/reset-password/:token"
                    element={<ResetPasswordPage />}
                  />
                  <Route path="/select-role" element={<RoleSelectPage />} />

                  {/* Public Certificate Verification & Showcase Routes */}
                  <Route path="/certificate/:certId" element={<CertificateVerifyPage />} />
                  <Route path="/verify/:certId" element={<CertificateVerifyPage />} />
                  <Route path="/certifications" element={<CertificationsPage />} />

                  <Route path="/login-success" element={<AuthSuccess />} />

                  <Route path="/projects" element={<ProjectsGallery />} />
                  <Route path="/components" element={<ComponentsPage />} />
                  <Route
                    path="/component-editor"
                    element={<ComponentEditorPage />}
                  />
                  <Route path="/alignment-lab" element={<ComponentLab />} />

                  <Route path="/adventure" element={<AdventureMapPage />} />
                  <Route path="/adventure/create" element={<AdventureCreatorPage />} />
                  <Route path="/adventure/edit/:mapId" element={<AdventureCreatorPage />} />
                  <Route path="/grade" element={<GradingPage />} />

                  {/* Guest accessible simulator */}
                  <Route
                    path="/simulator"
                    element={
                      <ResponsiveSimulatorRoute
                        desktopElement={<SimulatorPage />}
                      />
                    }
                  />
                  <Route
                    path="/mobile-simulator"
                    element={
                      <ResponsiveSimulatorRoute
                        desktopElement={<SimulatorPage />}
                      />
                    }
                  />

                  <Route
                    path="/simulator/live/:liveCode"
                    element={
                      <ResponsiveSimulatorRoute
                        desktopElement={<SimulatorPage />}
                      />
                    }
                  />
                  <Route
                    path="/mobile-simulator/live/:liveCode"
                    element={
                      <ResponsiveSimulatorRoute
                        desktopElement={<SimulatorPage />}
                      />
                    }
                  />

                  <Route
                    path="/simulator/share/:shareId"
                    element={
                      <ResponsiveSimulatorRoute
                        desktopElement={<SimulatorPage />}
                      />
                    }
                  />
                  <Route
                    path="/mobile-simulator/share/:shareId"
                    element={
                      <ResponsiveSimulatorRoute
                        desktopElement={<SimulatorPage />}
                      />
                    }
                  />

                  <Route
                    path="/simulator/share/:shareId/assignment/:classId/:assignmentId"
                    element={
                      <ResponsiveSimulatorRoute
                        desktopElement={<SimulatorPage />}
                      />
                    }
                  />
                  <Route
                    path="/simulator/assignment/:classId/:assignmentId"
                    element={
                      <ResponsiveSimulatorRoute
                        desktopElement={<SimulatorPage />}
                      />
                    }
                  />
                  <Route
                    path="/mobile-simulator/share/:shareId/assignment/:classId/:assignmentId"
                    element={
                      <ResponsiveSimulatorRoute
                        desktopElement={<SimulatorPage />}
                      />
                    }
                  />

                  <Route path="/explore" element={<ExploreCommunity />} />
                  <Route path="/community/:id" element={<ExploreCommunity />} />

                  <Route
                    path="/:projectName/demo"
                    element={
                      <ResponsiveSimulatorRoute
                        desktopElement={<SimulatorPage />}
                      />
                    }
                  />

                  <Route
                    path="/guide"
                    element={<Navigate to="/led-blink/guide" replace />}
                  />

                  <Route
                    path="/:projectName/guide"
                    element={<ProjectGuidePage />}
                  />

                  <Route
                    path="/:projectName/assessment"
                    element={<ProjectAssessmentPage />}
                  />
                  <Route
                    path="/:projectName/reading"
                    element={<ProjectTheoryPage />}
                  />
                  <Route
                    path="/:projectName/quiz"
                    element={<ProjectQuizPage />}
                  />
                  <Route
                    path="/:projectName/components"
                    element={<ProjectComponentUnlockPage />}
                  />
                  <Route
                    path="/:projectName/guided"
                    element={<GuidedSimulatorPage />}
                  />

                  {/* Protected: General User */}
                  <Route
                    path="/user/dashboard"
                    element={
                      <ProtectedRoute allowedRole="user">
                        <UserDashboard />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/user/profile"
                    element={
                      <ProtectedRoute allowedRole="user">
                        <UserProfilePage />
                      </ProtectedRoute>
                    }
                  />



                  {/* Protected: Student */}
                  <Route
                    path="/student/dashboard"
                    element={
                      <ProtectedRoute allowedRole="student">
                        <StudentDashboard />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/student/classes/:classId"
                    element={
                      <ProtectedRoute allowedRole="student">
                        <StudentClassDetailPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/student/profile"
                    element={
                      <ProtectedRoute allowedRole="student">
                        <StudentProfilePage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/student/certifications"
                    element={
                      <ProtectedRoute allowedRole="student">
                        <CertificationsPage />
                      </ProtectedRoute>
                    }
                  />

                  {/* Protected: Teacher */}
                  <Route
                    path="/teacher/dashboard"
                    element={
                      <ProtectedRoute allowedRole="teacher">
                        <TeacherDashboard />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/teacher/adventure-creator"
                    element={
                      <ProtectedRoute allowedRole="teacher">
                        <AdventureCreatorPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/teacher/classes/:classId"
                    element={
                      <ProtectedRoute allowedRole="teacher">
                        <TeacherClassDetailPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/teacher/classes/:classId/projects/:projectSlug/edit"
                    element={
                      <ProtectedRoute allowedRole="teacher">
                        <TeacherProjectContentEditor />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/teacher/profile"
                    element={
                      <ProtectedRoute allowedRole="teacher">
                        <TeacherProfilePage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/teacher/project-bank"
                    element={
                      <ProtectedRoute allowedRole="teacher">
                        <TeacherProjectBankPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/teacher/project-bank/new"
                    element={
                      <ProtectedRoute allowedRole="teacher">
                        <TeacherProjectContentEditor />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/teacher/project-bank/:projectSlug/edit"
                    element={
                      <ProtectedRoute allowedRole="teacher">
                        <TeacherProjectContentEditor />
                      </ProtectedRoute>
                    }
                  />

                  {/* Admin */}
                  <Route path="/admin" element={<AdminLandingPage />} />
                  <Route path="/admin/login" element={<AdminLoginPage />} />
                  <Route
                    path="/admin/dashboard"
                    element={
                      <ProtectedRoute allowedRole="admin">
                        <AdminPage />
                      </ProtectedRoute>
                    }
                  />

                  {/* Institute & School IT Manager Portal (strictly separate login) */}
                  <Route path="/institute" element={<InstituteLoginPage />} />
                  <Route path="/institute/login" element={<InstituteLoginPage />} />
                  <Route
                    path="/institute/dashboard"
                    element={
                      <ProtectedRoute allowedRole="institute_admin" loginRoute="/institute/login">
                        <InstituteDashboardPage />
                      </ProtectedRoute>
                    }
                  />

                  {/* Fallback */}
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
              </React.Suspense>
            </MaintenanceGuard>
            <NetworkStatusBanner />
          </GamificationProvider>
        </AuthProvider>
      </VisitorTracker>
    </BrowserRouter>
  );
}
