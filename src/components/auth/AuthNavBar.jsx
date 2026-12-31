import { useNavigate } from "react-router-dom";
import { ArrowLeft, Home } from "lucide-react";

const VARIANT_STYLES = {
  subtle: {
    border: "1px solid rgba(148, 163, 184, 0.35)",
    background: "transparent",
    color: "#64748b",
    padding: "6px 10px",
  },
  dark: {
    border: "1px solid #374151",
    background: "rgba(255,255,255,0.05)",
    color: "#d1d5db",
    padding: "6px 12px",
  },
};

export default function AuthNavBar({
  variant = "subtle",
  marginBottom = "16px",
  showIcons = true,
  className = "",
  buttonClassName = "",
}) {
  const navigate = useNavigate();
  const styles = VARIANT_STYLES[variant] || VARIANT_STYLES.subtle;

  const btnStyle = buttonClassName
    ? { padding: styles.padding, fontSize: "12px" }
    : {
        display: "inline-flex",
        alignItems: "center",
        gap: "6px",
        padding: styles.padding,
        borderRadius: "8px",
        border: styles.border,
        background: styles.background,
        color: styles.color,
        fontSize: "12px",
        fontWeight: 600,
        cursor: "pointer",
      };

  return (
    <nav
      aria-label="Auth page navigation"
      className={className}
      style={{
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        width: "100%",
        gap: "8px",
        marginBottom,
      }}
    >
      <button
        type="button"
        aria-label="Go back"
        onClick={() => (window.history.length > 1 ? navigate(-1) : navigate("/"))}
        className={buttonClassName}
        style={btnStyle}
      >
        {showIcons && <ArrowLeft size={14} aria-hidden="true" />}
        <span>{showIcons ? "Back" : "← Back"}</span>
      </button>
      <button
        type="button"
        aria-label="Go to home page"
        onClick={() => navigate("/")}
        className={buttonClassName}
        style={btnStyle}
      >
        {showIcons && <Home size={14} aria-hidden="true" />}
        <span>Home</span>
      </button>
    </nav>
  );
}
