import { useState } from "react";
import { ImagePlus, Upload, X } from "lucide-react";
import { probeCampusHealth } from "../../../config/serverRouting";

export default function TeacherEditClassModal({
  editForm,
  onEditInputChange,
  onImageUpload,
  onRemoveImage,
  onClose,
  onSubmit,
  editError,
  updatingClass,
}) {
  const [campusTestState, setCampusTestState] = useState(null);

  const handleTestCampus = async () => {
    const target = String(editForm.lanServerUrl || "").trim();
    if (!target) {
      setCampusTestState({ ok: false, message: "Enter a Campus Server URL first." });
      return;
    }
    setCampusTestState({ ok: null, message: "Testing connection…" });
    const res = await probeCampusHealth(target);
    if (res.ok) {
      setCampusTestState({
        ok: true,
        message: `Connected (${res.latencyMs} ms)${res.campusMode ? " — Campus Mode active" : ""}.`,
      });
    } else {
      setCampusTestState({
        ok: false,
        message: res.error || "Campus server unreachable.",
      });
    }
  };

  return (
    <div
      className="teacher-modal"
      role="dialog"
      aria-modal="true"
      aria-label="Edit class details"
    >
      <div className="teacher-modal__backdrop" onClick={onClose} />
      <section className="teacher-modal__content teacher-modal__content--class-editor">
        <header className="teacher-modal__header">
          <div>
            <p className="teacher-modal__eyebrow">Classroom Settings</p>
            <h3>Edit Class Details</h3>
          </div>
          <button type="button" onClick={onClose} aria-label="Close modal">
            <X size={16} />
          </button>
        </header>

        <form className="teacher-modal__form" onSubmit={onSubmit}>
          <label>
            <span>Class Name</span>
            <input
              type="text"
              name="name"
              value={editForm.name}
              onChange={onEditInputChange}
              required
            />
          </label>

          <label>
            <span>Class Bio</span>
            <textarea
              name="bio"
              value={editForm.bio}
              onChange={onEditInputChange}
              rows={3}
              placeholder="Short class summary"
            />
          </label>

          <div className="teacher-upload-field">
            <div className="teacher-upload-field__copy">
              <span>Header Image</span>
              <small>Upload a banner image for the classroom card and header.</small>
            </div>

            <label className="teacher-upload-dropzone teacher-upload-dropzone--image">
              <input
                type="file"
                accept="image/*"
                onChange={onImageUpload}
              />
              {editForm.image ? (
                <>
                  <img
                    src={editForm.image}
                    alt="Class header preview"
                    className="teacher-upload-dropzone__preview"
                  />
                  <span className="teacher-upload-dropzone__overlay">
                    <ImagePlus size={16} />
                    Replace image
                  </span>
                  <button
                    type="button"
                    className="teacher-upload-dropzone__remove"
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      onRemoveImage();
                    }}
                    aria-label="Remove image"
                  >
                    <X size={14} />
                  </button>
                </>
              ) : (
                <span className="teacher-upload-dropzone__empty">
                  <Upload size={18} />
                  Upload image
                </span>
              )}
            </label>
          </div>

          <label>
            <span>School Campus Server URL (Optional)</span>
            <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
              <input
                type="url"
                name="lanServerUrl"
                value={editForm.lanServerUrl || ""}
                onChange={onEditInputChange}
                placeholder="https://openhw.local or http://192.168.1.50:5000"
                style={{ flex: 1 }}
              />
              <button
                type="button"
                className="teacher-button teacher-button--ghost"
                onClick={handleTestCampus}
                style={{ whiteSpace: "nowrap" }}
              >
                Test Connection
              </button>
            </div>
            <small style={{ display: "block", marginTop: "4px", opacity: 0.78 }}>
              {editForm.campusJoinCode
                ? `6-digit school code: ${editForm.campusJoinCode}`
                : "A 6-digit school code is generated automatically when saved."}
            </small>
            {campusTestState ? (
              <small
                style={{
                  display: "block",
                  marginTop: "4px",
                  color:
                    campusTestState.ok === true
                      ? "#10b981"
                      : campusTestState.ok === false
                        ? "#f59e0b"
                        : "inherit",
                }}
              >
                {campusTestState.message}
              </small>
            ) : null}
          </label>

          {editError ? (
            <p className="teacher-inline-state teacher-inline-state--error">
              {editError}
            </p>
          ) : null}

          <div className="teacher-modal__actions">
            <button
              type="button"
              className="teacher-button teacher-button--ghost"
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="teacher-button teacher-button--primary"
              disabled={updatingClass}
            >
              {updatingClass ? "Saving..." : "Save changes"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
