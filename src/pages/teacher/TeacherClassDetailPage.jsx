import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import {
  Plus, Settings, Bell, GraduationCap, Folder, Layers,
  FileText, HelpCircle, FolderKanban, ArrowLeft,
} from "lucide-react";
import { useNavigate, useParams, Link } from "react-router-dom";
import TeacherClassDetailSkeleton from "../../components/teacher/class-detail/TeacherClassDetailSkeleton.jsx";
import TeacherClassHeader from "../../components/teacher/class-detail/TeacherClassHeader.jsx";
import TeacherClassMainContent from "../../components/teacher/class-detail/TeacherClassMainContent.jsx";
import TeacherClassSidebar from "../../components/teacher/class-detail/TeacherClassSidebar.jsx";
import TeacherComposerModal from "../../components/teacher/class-detail/TeacherComposerModal.jsx";
import TeacherEditClassModal from "../../components/teacher/class-detail/TeacherEditClassModal.jsx";
import TeacherAssignmentSubmissionsModal from "../../components/teacher/class-detail/TeacherAssignmentSubmissionsModal.jsx";
import ClassroomFilePreviewModal from "../../components/common/ClassroomFilePreviewModal.jsx";
import ProjectBankModal from "../../components/teacher/class-detail/ProjectBankModal.jsx";
import AdventureCreatorModal from "../../components/adventure/AdventureCreatorModal.jsx";
import AssignPublicMapModal from "../../components/teacher/class-detail/AssignPublicMapModal.jsx";
import {
  fetchAdventureMaps,
  deleteAdventureMap,
  unassignAdventureMapFromClassroom,
} from "../../services/adventureMapService.js";
import { uploadClassroomFiles } from "../../components/teacher/class-detail/uploadUtils.js";
import { useAuth } from "../../context/AuthContext.jsx";
import {
  createClassAssignment,
  createClassNotice,
  deleteClassAssignment,
  deleteClassNotice,
  deleteClassroom,
  getAssignmentSubmissions,
  getClassAssignments,
  getClassroomById,
  getClassroomNotices,
  getClassroomStudents,
  removeClassroomStudent,
  updateClassroom,
  updateClassroomCampus,
} from "../../services/classroomService.js";
import {
  createLiveSimulationSession,
  endLiveSimulationSession,
  fetchActiveClassLiveSimulation,
} from "../../services/simulatorService.js";
import {
  getClassAdventureConfig,
  getClassAdventureStudentProgress,
  updateClassAdventureConfig,
} from "../../services/classAdventureService.js";
import { buildFallbackClassAdventureContent } from "../../services/classAdventureAdapter.js";
import { importToProjectBank } from "../../services/projectBankService.js";

export default function TeacherClassDetailPage() {
  const { classId } = useParams();
  const navigate = useNavigate();
  const { user, logout } = useAuth();

  const [classroom, setClassroom] = useState(null);
  const [notices, setNotices] = useState([]);
  const [assignments, setAssignments] = useState([]);
  const [students, setStudents] = useState([]);

  const [noticeInput, setNoticeInput] = useState("");
  const [noticeForm, setNoticeForm] = useState({
    title: "",
    message: "",
  });
  const [assignmentForm, setAssignmentForm] = useState({
    title: "",
    description: "",
    dueDate: "",
    templateUrl: "",
    links: [""],
    isAutogradingEnabled: false,
    autogradingKey: "",
  });

  const [noticeFiles, setNoticeFiles] = useState([]);
  const [assignmentFiles, setAssignmentFiles] = useState([]);

  const [loading, setLoading] = useState(true);
  const [postingNotice, setPostingNotice] = useState(false);
  const [postingAssignment, setPostingAssignment] = useState(false);
  const [deletingClass, setDeletingClass] = useState(false);
  const [deletingNoticeId, setDeletingNoticeId] = useState(null);
  const [deletingAssignmentId, setDeletingAssignmentId] = useState(null);
  const [removingStudentId, setRemovingStudentId] = useState(null);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");

  const [activeTab, setActiveTab] = useState("stream");
  const [showComposer, setShowComposer] = useState(false);
  const [composerMode, setComposerMode] = useState("assignment");
  const [activeLiveSession, setActiveLiveSession] = useState(null);
  const [endingLiveSession, setEndingLiveSession] = useState(false);

  const [showClassMenu, setShowClassMenu] = useState(false);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [updatingClass, setUpdatingClass] = useState(false);
  const [editError, setEditError] = useState("");
  const [editForm, setEditForm] = useState({
    name: "",
    bio: "",
    image: "",
    lanServerUrl: "",
    campusJoinCode: "",
  });

  const [activeAssignmentId, setActiveAssignmentId] = useState(null);
  const [submissionsState, setSubmissionsState] = useState({
    loading: false,
    error: "",
    data: null,
  });
  const [assignmentMetrics, setAssignmentMetrics] = useState({});
  const [showCodeMenu, setShowCodeMenu] = useState(false);
  const [peopleSearch, setPeopleSearch] = useState("");
  const [previewFile, setPreviewFile] = useState(null);
  const [adventureContent, setAdventureContent] = useState(buildFallbackClassAdventureContent());
  const [studentAdventureProgress, setStudentAdventureProgress] = useState({
    students: [],
    summary: { totalStudents: 0, activeStudents: 0 },
  });
  const [savingAdventureConfig, setSavingAdventureConfig] = useState(false);
  const [showProjectBankModal, setShowProjectBankModal] = useState(false);
  const [projectBankWorldId, setProjectBankWorldId] = useState(null);
  const [importingBankProject, setImportingBankProject] = useState(false);

  const [classroomMaps, setClassroomMaps] = useState([]);
  const [loadingClassroomMaps, setLoadingClassroomMaps] = useState(false);
  const [isAdventureCreatorOpen, setIsAdventureCreatorOpen] = useState(false);
  const [editingAdventureMap, setEditingAdventureMap] = useState(null);
  const [isAssignMapModalOpen, setIsAssignMapModalOpen] = useState(false);
  const [assignModalTab, setAssignModalTab] = useState("public");

  const classMenuRef = useRef(null);
  const codeMenuRef = useRef(null);

  const avatarInitials = user?.name ? user.name.slice(0, 2).toUpperCase() : "TC";

  const markStats = useMemo(() => {
    const withDueDate = assignments.filter((item) => item.dueDate);
    const upcoming = withDueDate.filter(
      (item) => new Date(item.dueDate).getTime() >= Date.now(),
    );
    const closed = withDueDate.filter(
      (item) => new Date(item.dueDate).getTime() < Date.now(),
    );

    return {
      total: assignments.length,
      upcoming: upcoming.length,
      closed: closed.length,
      noDueDate: assignments.length - withDueDate.length,
    };
  }, [assignments]);

  const streamItems = useMemo(() => {
    const noticeItems = notices.map((notice) => ({
      id: notice._id,
      type: "notice",
      title: notice.title || "Class notice",
      body: notice.message,
      createdAt: notice.createdAt,
      createdBy: notice.createdBy,
      raw: notice,
    }));

    const assignmentItems = assignments.map((assignment) => ({
      id: assignment._id,
      type: "assignment",
      title: assignment.title || "Assignment",
      body: assignment.description || "",
      createdAt: assignment.createdAt || assignment.updatedAt,
      dueDate: assignment.dueDate,
      raw: assignment,
    }));

    return [...assignmentItems, ...noticeItems].sort((a, b) => {
      const left = new Date(a.createdAt || 0).getTime();
      const right = new Date(b.createdAt || 0).getTime();
      return right - left;
    });
  }, [assignments, notices]);

  useEffect(() => {
    if (!info) return undefined;

    const timeoutId = setTimeout(() => {
      setInfo("");
    }, 3000);

    return () => clearTimeout(timeoutId);
  }, [info]);

  useEffect(() => {
    const loadDetailData = async () => {
      if (!classId) return;

      setLoading(true);
      setError("");

      try {
        const classData = await getClassroomById(classId);
        setClassroom(classData);

        const [noticesResponse, assignmentsResponse, studentsResponse] =
          await Promise.all([
            getClassroomNotices(classId),
            getClassAssignments(classId),
            getClassroomStudents(classId),
          ]);

        setNotices(noticesResponse);
        setAssignments(assignmentsResponse);
        setStudents(studentsResponse);
      } catch (detailError) {
        setError(detailError.message || "Failed to load class details");
      } finally {
        setLoading(false);
      }
    };

    loadDetailData();
  }, [classId]);

  useEffect(() => {
    let cancelled = false;
    const loadAdventureData = async () => {
      if (!classId || !classroom || activeTab !== "adventure") return;
      try {
        const [configResponse, progressResponse] = await Promise.all([
          getClassAdventureConfig(classId),
          getClassAdventureStudentProgress(classId),
        ]);
        if (cancelled) return;

        const serverConfig = configResponse?.config;
        if (serverConfig) {
          setAdventureContent((current) => {
            const currentWorlds = current?.worlds || [];
            const currentProjects = current?.projects || [];

            const serverWorldIds = new Set((serverConfig.worlds || []).map(w => w.id));
            const serverProjectIds = new Set((serverConfig.projects || []).map(p => p.id));

            const mergedWorlds = [
              ...(serverConfig.worlds || []),
              ...currentWorlds.filter(w => !serverWorldIds.has(w.id)),
            ].sort((a, b) => (a.order || 0) - (b.order || 0));

            const mergedProjects = [
              ...(serverConfig.projects || []),
              ...currentProjects.filter(p => !serverProjectIds.has(p.id)),
            ];

            return {
              ...serverConfig,
              worlds: mergedWorlds,
              projects: mergedProjects,
            };
          });
        }
        // If no serverConfig, keep current state (do nothing)

        setStudentAdventureProgress(progressResponse || { students: [], summary: { totalStudents: 0, activeStudents: 0 } });
      } catch (loadError) {
        if (!cancelled) {
          setError(loadError.message || "Failed to load adventure data");
        }
      }
    };
    loadAdventureData();
    return () => {
      cancelled = true;
    };
  }, [activeTab, classId, classroom]);

  const loadClassroomMaps = useCallback(async () => {
    if (!classId) return;
    setLoadingClassroomMaps(true);
    try {
      const res = await fetchAdventureMaps({ classroomId: classId });
      setClassroomMaps(res?.maps || []);
    } catch (err) {
      console.error("Failed to load classroom adventure maps:", err);
    } finally {
      setLoadingClassroomMaps(false);
    }
  }, [classId]);

  useEffect(() => {
    if (classId) {
      loadClassroomMaps();
    }
  }, [classId, loadClassroomMaps]);

  const handleOpenCreateMap = () => {
    setEditingAdventureMap(null);
    setIsAdventureCreatorOpen(true);
  };

  const handleEditMap = (map) => {
    setEditingAdventureMap(map);
    setIsAdventureCreatorOpen(true);
  };

  const handleDeleteMap = async (map) => {
    if (!window.confirm(`Are you sure you want to delete "${map.title}"? This cannot be undone.`)) return;
    try {
      await deleteAdventureMap(map._id);
      setInfo("Adventure map deleted successfully.");
      loadClassroomMaps();
    } catch (err) {
      setError(err.message || "Failed to delete adventure map.");
    }
  };

  const handleUnassignMap = async (map) => {
    if (!window.confirm(`Unassign "${map.title}" from this classroom? Students will no longer see this map.`)) return;
    try {
      await unassignAdventureMapFromClassroom(classId, map._id);
      setInfo(`Unassigned "${map.title}" from classroom.`);
      loadClassroomMaps();
    } catch (err) {
      setError(err.message || "Failed to unassign adventure map.");
    }
  };

  useEffect(() => {
    if (!showComposer) return undefined;

    const onEsc = (event) => {
      if (event.key === "Escape") {
        setShowComposer(false);
      }
    };

    window.addEventListener("keydown", onEsc);
    return () => window.removeEventListener("keydown", onEsc);
  }, [showComposer]);

  useEffect(() => {
    if (!showClassMenu && !showCodeMenu) return undefined;

    const onPointerDown = (event) => {
      if (!classMenuRef.current?.contains(event.target)) {
        setShowClassMenu(false);
      }

      if (!codeMenuRef.current?.contains(event.target)) {
        setShowCodeMenu(false);
      }
    };

    const onEsc = (event) => {
      if (event.key === "Escape") {
        setShowClassMenu(false);
        setShowCodeMenu(false);
      }
    };

    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onEsc);

    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onEsc);
    };
  }, [showClassMenu, showCodeMenu]);

  useEffect(() => {
    let cancelled = false;

    const loadAssignmentMetrics = async () => {
      if (!classId || assignments.length === 0) {
        setAssignmentMetrics({});
        return;
      }

      const entries = await Promise.all(
        assignments.map(async (assignment) => {
          try {
            const response = await getAssignmentSubmissions(
              classId,
              assignment._id,
            );
            return [
              assignment._id,
              response?.stats || {
                submittedCount: 0,
                classStudentCount: students.length || 0,
              },
            ];
          } catch (e) {
            return [
              assignment._id,
              { submittedCount: 0, classStudentCount: students.length || 0 },
            ];
          }
        }),
      );

      if (!cancelled) {
        setAssignmentMetrics(Object.fromEntries(entries));
      }
    };

    loadAssignmentMetrics();

    return () => {
      cancelled = true;
    };
  }, [classId, assignments, students.length]);

  const handleLogout = async () => {
    await logout();
    navigate("/");
  };



  const handlePostNotice = async (event) => {
    event.preventDefault();

    if (!noticeInput.trim()) return;

    setPostingNotice(true);
    setError("");

    try {
      await createClassNotice(classId, {
        title: "Class Update",
        message: noticeInput,
        attachments: [],
      });
      setNoticeInput("");
      setNotices(await getClassroomNotices(classId));
      setShowComposer(false);
    } catch (postError) {
      setError(postError.message || "Failed to post notice");
    } finally {
      setPostingNotice(false);
    }
  };

  const handleNoticeComposerInput = (event) => {
    setNoticeForm((current) => ({
      ...current,
      [event.target.name]: event.target.value,
    }));
  };

  const handleNoticeFilesChange = async (event) => {
    try {
      const uploadedFiles = await uploadClassroomFiles(event.target.files, {
        classId,
        category: "notices",
        maxFiles: 6,
        allowedTypes: ["application/pdf", "image"],
      });

      setNoticeFiles((current) => [...current, ...uploadedFiles]);
      setError("");
    } catch (fileError) {
      setError(fileError.message || "Failed to upload notice files");
    } finally {
      event.target.value = "";
    }
  };

  const handleCreateNoticeFromComposer = async (event) => {
    event.preventDefault();

    if (!noticeForm.message.trim()) return;

    setPostingNotice(true);
    setError("");

    try {
      await createClassNotice(classId, {
        title: noticeForm.title || "Class Update",
        message: noticeForm.message,
        attachments: noticeFiles,
      });
      setNoticeForm({ title: "", message: "" });
      setNoticeFiles([]);
      setNotices(await getClassroomNotices(classId));
      setShowComposer(false);
    } catch (postError) {
      setError(postError.message || "Failed to post notice");
    } finally {
      setPostingNotice(false);
    }
  };

  const handleAssignmentInput = (event) => {
    setAssignmentForm((current) => ({
      ...current,
      [event.target.name]: event.target.value,
    }));
  };

  const handleAssignmentFilesChange = async (event) => {
    try {
      const uploadedFiles = await uploadClassroomFiles(event.target.files, {
        classId,
        category: "assignments",
        maxFiles: 8,
        allowedTypes: ["application/pdf", "image"],
      });

      setAssignmentFiles((current) => [...current, ...uploadedFiles]);
      setError("");
    } catch (fileError) {
      setError(fileError.message || "Failed to upload assignment files");
    } finally {
      event.target.value = "";
    }
  };

  const handleCreateAssignment = async (event) => {
    event.preventDefault();

    const normalizedTitle = String(assignmentForm.title || "").trim();
    if (!normalizedTitle) return;

    const normalizedDescription = String(assignmentForm.description || "").trim();
    const normalizedDueDate = String(assignmentForm.dueDate || "").trim();
    const normalizedTemplateUrl = String(assignmentForm.templateUrl || "").trim();
    const normalizedTemplateShareId =
      normalizedTemplateUrl.match(/\/simulator\/share\/([^/?#]+)/)?.[1] || undefined;
    const normalizedLinks = (assignmentForm.links || [])
      .map((link) => String(link || "").trim())
      .filter(Boolean);
    const normalizedAttachments = (assignmentFiles || [])
      .map((file) => String(file || "").trim())
      .filter(Boolean);

    setPostingAssignment(true);
    setError("");

    try {
      await createClassAssignment(classId, {
        title: normalizedTitle,
        description: normalizedDescription || undefined,
        dueDate: normalizedDueDate || undefined,
        templateUrl: normalizedTemplateUrl || undefined,
        templateShareId: normalizedTemplateShareId,
        links: normalizedLinks,
        attachments: normalizedAttachments,
        files: normalizedAttachments,
        isAutogradingEnabled: !!assignmentForm.isAutogradingEnabled,
        autogradingKey: assignmentForm.autogradingKey || undefined,
      });

      setAssignmentForm({
        title: "",
        description: "",
        dueDate: "",
        templateUrl: "",
        links: [""],
        isAutogradingEnabled: false,
        autogradingKey: "",
      });
      setAssignmentFiles([]);
      setAssignments(await getClassAssignments(classId));
      setShowComposer(false);
      setActiveTab("classwork");
    } catch (assignmentError) {
      setError(assignmentError.message || "Failed to create assignment");
    } finally {
      setPostingAssignment(false);
    }
  };

  const handleDeleteNotice = async (noticeId) => {
    setDeletingNoticeId(noticeId);

    try {
      await deleteClassNotice(classId, noticeId);
      setNotices(await getClassroomNotices(classId));
    } catch (deleteError) {
      setError(deleteError.message || "Failed to delete notice");
    } finally {
      setDeletingNoticeId(null);
    }
  };

  const handleAssignmentLinkChange = (index, value) => {
    setAssignmentForm((current) => ({
      ...current,
      links: (current.links || []).map((link, idx) => (idx === index ? value : link)),
    }));
  };

  const handleAddAssignmentLink = () => {
    setAssignmentForm((current) => ({
      ...current,
      links: [...(current.links || []), ""],
    }));
  };

  const handleRemoveAssignmentLink = (index) => {
    setAssignmentForm((current) => {
      const nextLinks = (current.links || []).filter((_, idx) => idx !== index);
      return {
        ...current,
        links: nextLinks.length > 0 ? nextLinks : [""],
      };
    });
  };

  const handleDeleteAssignment = async (assignmentId) => {
    if (activeAssignmentId === assignmentId) {
      setActiveAssignmentId(null);
      setSubmissionsState({ loading: false, error: "", data: null });
    }

    setDeletingAssignmentId(assignmentId);

    try {
      await deleteClassAssignment(classId, assignmentId);
      const refreshedAssignments = await getClassAssignments(classId);
      setAssignments(refreshedAssignments);
    } catch (deleteError) {
      setError(deleteError.message || "Failed to delete assignment");
    } finally {
      setDeletingAssignmentId(null);
    }
  };

  const handleRemoveAssignmentFile = (index) => {
    setAssignmentFiles((current) => current.filter((_, idx) => idx !== index));
  };

  const handleRemoveNoticeFile = (index) => {
    setNoticeFiles((current) => current.filter((_, idx) => idx !== index));
  };

  const handleDeleteClass = async () => {
    const shouldDelete = window.confirm(
      "Delete this class and all assignments/notices?",
    );
    if (!shouldDelete) return;

    setDeletingClass(true);

    try {
      await deleteClassroom(classId);
      navigate("/teacher/dashboard");
    } catch (deleteError) {
      setError(deleteError.message || "Failed to delete class");
    } finally {
      setDeletingClass(false);
    }
  };

  const openEditModal = () => {
    setShowClassMenu(false);
    setEditError("");
    setEditForm({
      name: classroom?.name || "",
      bio: classroom?.bio || "",
      image: classroom?.image || "",
      lanServerUrl: classroom?.lanServerUrl || "",
      campusJoinCode: classroom?.campusJoinCode || "",
    });
    setIsEditModalOpen(true);
  };

  const handleEditInput = (event) => {
    setEditForm((current) => ({
      ...current,
      [event.target.name]: event.target.value,
    }));
  };

  const handleEditImageUpload = async (event) => {
    try {
      const [image] = await uploadClassroomFiles(event.target.files, {
        classId,
        category: "classes",
        maxFiles: 1,
        allowedTypes: ["image"],
      });

      if (image) {
        setEditForm((current) => ({
          ...current,
          image,
        }));
        setEditError("");
      }
    } catch (uploadError) {
      setEditError(uploadError.message || "Failed to upload class image");
    } finally {
      event.target.value = "";
    }
  };

  const handleUpdateClassroom = async (event) => {
    event.preventDefault();

    if (!editForm.name.trim()) {
      setEditError("Class name is required");
      return;
    }

    setUpdatingClass(true);
    setEditError("");

    try {
      let updated = await updateClassroom(classId, {
        name: editForm.name,
        bio: editForm.bio,
        image: editForm.image,
      });
      const prevLanUrl = (classroom?.lanServerUrl || "").trim();
      const nextLanUrl = (editForm.lanServerUrl || "").trim();
      if (nextLanUrl !== prevLanUrl) {
        updated = await updateClassroomCampus(classId, {
          lanServerUrl: nextLanUrl,
        });
      }
      setClassroom(updated);
      setIsEditModalOpen(false);
      setInfo("Class details updated successfully.");
    } catch (updateError) {
      setEditError(updateError.message || "Failed to update classroom");
    } finally {
      setUpdatingClass(false);
    }
  };

  const handleSelectAssignment = async (assignmentId) => {
    if (activeAssignmentId === assignmentId) {
      setActiveAssignmentId(null);
      setSubmissionsState({ loading: false, error: "", data: null });
      return;
    }

    setActiveAssignmentId(assignmentId);
    setSubmissionsState({ loading: true, error: "", data: null });

    try {
      const response = await getAssignmentSubmissions(classId, assignmentId);
      setSubmissionsState({ loading: false, error: "", data: response });
    } catch (submissionError) {
      setSubmissionsState({
        loading: false,
        error: submissionError.message || "Failed to load submissions",
        data: null,
      });
    }
  };

  const handleRemoveStudent = async (studentId) => {
    setRemovingStudentId(studentId);

    try {
      const updatedStudents = await removeClassroomStudent(classId, studentId);
      setStudents(updatedStudents);
      setInfo("Student removed from class.");
    } catch (removeError) {
      setError(removeError.message || "Failed to remove student");
    } finally {
      setRemovingStudentId(null);
    }
  };

  const handleShareClass = async () => {
    if (!classroom) return;

    const joinUrl = `${window.location.origin}/student/dashboard?joinCode=${encodeURIComponent(classroom.joinCode)}`;
    const shareText = `Join ${classroom.name} using class code: ${classroom.joinCode}`;

    try {
      if (navigator.share) {
        await navigator.share({
          title: `${classroom.name} Class Invite`,
          text: shareText,
          url: joinUrl,
        });
      } else {
        await navigator.clipboard.writeText(`${shareText}\n${joinUrl}`);
      }

      setInfo("Class invite copied/shared successfully.");
      setShowCodeMenu(false);
    } catch (shareError) {
      setError(shareError.message || "Failed to share class invite");
    }
  };

  const handleCopyClassCode = async () => {
    if (!classroom?.joinCode) return;

    try {
      await navigator.clipboard.writeText(classroom.joinCode);
      setInfo("Class code copied.");
      setShowCodeMenu(false);
    } catch (copyError) {
      setError(copyError.message || "Failed to copy class code");
    }
  };

  const refreshActiveLiveSession = useCallback(async () => {
    if (!classId) return;
    try {
      const session = await fetchActiveClassLiveSimulation(classId);
      setActiveLiveSession(session || null);
    } catch {
      /* non-fatal */
    }
  }, [classId]);

  useEffect(() => {
    refreshActiveLiveSession();
    const onFocus = () => refreshActiveLiveSession();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshActiveLiveSession]);

  const handleOpenLiveMeeting = async () => {
    if (!classroom?._id) return;

    const popup = window.open("about:blank", "_blank");
    if (popup) {
      popup.opener = null;
      popup.document.title = activeLiveSession?.sessionCode ? "Opening live meeting" : "Starting live meeting";
      popup.document.body.style.margin = "0";
      popup.document.body.style.fontFamily = "Inter, system-ui, sans-serif";
      popup.document.body.style.display = "grid";
      popup.document.body.style.minHeight = "100vh";
      popup.document.body.style.placeItems = "center";
      popup.document.body.style.background = "#f8fafc";
      popup.document.body.style.color = "#0f172a";
      popup.document.body.textContent = activeLiveSession?.sessionCode ? "Opening live meeting..." : "Starting live meeting...";
    }

    try {
      const session = activeLiveSession?.sessionCode
        ? activeLiveSession
        : await createLiveSimulationSession({
            classId: classroom._id,
            name: `${classroom.name || "Class"} Live Simulation`,
            board: "arduino_uno",
            components: [],
            connections: [],
            code: "",
            projectFiles: [],
            openCodeTabs: [],
            activeCodeFileId: "",
          });

      if (!session?.sessionCode) {
        throw new Error("Live session code was not generated.");
      }

      setActiveLiveSession(session);
      const liveMeetingUrl = `${window.location.origin}/simulator/live/${encodeURIComponent(session.sessionCode)}?role=teacher`;
      if (popup) {
        popup.location.href = liveMeetingUrl;
      } else {
        window.open(liveMeetingUrl, "_blank", "noopener,noreferrer");
      }

      try {
        await navigator.clipboard.writeText(session.sessionCode);
        setInfo(`Live simulator active. Join code ${session.sessionCode} copied.`);
      } catch (e) {
        setInfo(`Live simulator active. Share join code ${session.sessionCode} with students.`);
      }
    } catch (liveMeetingError) {
      if (popup) popup.close();
      setError(liveMeetingError.message || "Failed to start live meeting.");
    }
  };

  const handleEndLiveMeeting = async () => {
    if (!activeLiveSession?.sessionCode || endingLiveSession) return;
    setEndingLiveSession(true);
    setError("");
    try {
      await endLiveSimulationSession(activeLiveSession.sessionCode);
      setActiveLiveSession(null);
      setInfo("Live meeting ended.");
    } catch (err) {
      setError(err?.response?.data?.message || err.message || "Failed to stop live meeting.");
    } finally {
      setEndingLiveSession(false);
    }
  };

  const handleAdventureContentChange = (nextContent) => {
    setAdventureContent(nextContent);
  };

  const handleAddWorld = () => {
    setAdventureContent((current) => {
      const worlds = current?.worlds || [];
      const index = worlds.length + 1;
      return {
        ...current,
        worlds: [...worlds, { id: `world-${index}-${Date.now()}`, title: `World ${index}`, theme: "", color: "#3b82f6", icon: "🧭", order: index }],
      };
    });
  };

  const handleMoveWorld = (worldId, delta) => {
    setAdventureContent((current) => {
      const worlds = [...(current?.worlds || [])].sort((a, b) => (a.order || 0) - (b.order || 0));
      const index = worlds.findIndex((world) => world.id === worldId);
      const nextIndex = index + delta;
      if (index < 0 || nextIndex < 0 || nextIndex >= worlds.length) return current;
      [worlds[index], worlds[nextIndex]] = [worlds[nextIndex], worlds[index]];
      return { ...current, worlds: worlds.map((world, idx) => ({ ...world, order: idx + 1 })) };
    });
  };

  const handleAddProject = (worldId) => {
    if (!worldId) return;
    setAdventureContent((current) => {
      const projects = current?.projects || [];
      return {
        ...current,
        projects: [
          {
            id: `project-${Date.now()}`,
            slug: `custom-project-${Date.now()}`,
            worldId,
            order: 1,
            enabled: true,
            title: "Custom Project 1",
            prerequisite: null,
            xpReward: 100,
            rewardComponents: [],
            theory: [],
            quizQuestions: [],
            nodes: [
              { id: "read", type: "theory", title: "Reading", order: 1, content: {} },
              { id: "quiz", type: "quiz", title: "Quiz", order: 2, content: {} },
              { id: "unlock", type: "reward", title: "Component Unlock", order: 3, content: {} },
              { id: "sim", type: "assessment", title: "Project Assessment", order: 4, content: {} },
            ],
          },
          ...projects.map((project) => ({
            ...project,
            order: (project.order || 0) + 1,
          })),
        ],
      };
    });
  };

  const handleDeleteWorld = (worldId) => {
    if (!window.confirm("Delete this world and all its projects?")) return;
    setAdventureContent((current) => {
      const worlds = (current?.worlds || []).filter((w) => w.id !== worldId);
      const projects = (current?.projects || []).filter((p) => p.worldId !== worldId);
      return { ...current, worlds, projects };
    });
  };

  const handleDeleteProject = (projectId) => {
    if (!window.confirm("Delete this project and all its nodes?")) return;
    setAdventureContent((current) => ({
      ...current,
      projects: (current?.projects || []).filter((p) => p.id !== projectId),
    }));
  };

  const handleMoveProject = (projectId, delta) => {
    setAdventureContent((current) => {
      const projects = [...(current?.projects || [])].sort((a, b) => (a.order || 0) - (b.order || 0));
      const index = projects.findIndex((project) => project.id === projectId);
      const nextIndex = index + delta;
      if (index < 0 || nextIndex < 0 || nextIndex >= projects.length) return current;
      [projects[index], projects[nextIndex]] = [projects[nextIndex], projects[index]];
      return { ...current, projects: projects.map((project, idx) => ({ ...project, order: idx + 1 })) };
    });
  };

  const handleSaveAdventureConfig = async () => {
    setSavingAdventureConfig(true);
    setError("");
    try {
      const response = await updateClassAdventureConfig(classId, adventureContent);
      setAdventureContent(response?.config || adventureContent);
      setInfo("Adventure configuration updated.");
    } catch (saveError) {
      setError(saveError.message || "Failed to save adventure configuration");
    } finally {
      setSavingAdventureConfig(false);
    }
  };

  const handleOpenProjectEditor = (projectId, projectSlug) => {
    navigate(`/teacher/classes/${classId}/projects/${projectSlug}/edit`);
  };

  const handleAddProjectFromBank = async (bankProject) => {
    const targetWorldId = projectBankWorldId || bankProject.worldId;
    if (!targetWorldId) return;
    setImportingBankProject(true);
    try {
      const response = await importToProjectBank({ project: bankProject });
      const entry = response.project || response;
      handleAddProjectFromBankEntry(targetWorldId, entry);
      setInfo("Project imported from bank.");
    } catch (err) {
      handleAddProjectFromBankEntry(targetWorldId, bankProject);
      setInfo("Project added from bank.");
    } finally {
      setImportingBankProject(false);
      setShowProjectBankModal(false);
      setProjectBankWorldId(null);
    }
  };

  const handleAddProjectFromBankEntry = (worldId, bankProject) => {
    const project = {
      id: `project-${Date.now()}`,
      slug: bankProject.slug || `bank-${Date.now()}`,
      worldId: worldId,
      order: (adventureContent?.projects || []).length + 1,
      enabled: true,
      title: bankProject.title || "Imported Project",
      subtitle: bankProject.subtitle || "",
      description: bankProject.description || "",
      prerequisite: bankProject.prerequisite || null,
      xpReward: bankProject.xpReward || 100,
      rewardComponents: bankProject.rewardComponents || [],
      theory: bankProject.theory || [],
      quizQuestions: bankProject.quizQuestions || [],
      nodes: bankProject.nodes || [
        { id: "read", type: "theory", title: "Reading", order: 1, content: {} },
        { id: "quiz", type: "quiz", title: "Quiz", order: 2, content: {} },
        { id: "unlock", type: "reward", title: "Component Unlock", order: 3, content: {} },
        { id: "sim", type: "assessment", title: "Project Assessment", order: 4, content: {} },
      ],
      assessment: bankProject.assessment || {},
      guidedSteps: bankProject.guidedSteps || [],
    };
    setAdventureContent((current) => {
      const projects = current?.projects || [];
      return {
        ...current,
        projects: [...projects, project],
      };
    });
  };

  const handleOpenProjectBank = (worldId) => {
    setProjectBankWorldId(worldId);
    setShowProjectBankModal(true);
  };

  if (loading) {
    return (
      <div className="student-db-layout" style={{ alignItems: 'center', justifyContent: 'center', display: 'flex' }}>
        <div style={{ color: '#64748b', fontSize: '14px', fontWeight: 700 }}>Loading class...</div>
      </div>
    );
  }

  if (!classroom) {
    return (
      <div className="teacher-class-page">
        <p className="teacher-inline-state teacher-inline-state--error">
          {error || "Class not found"}
        </p>
      </div>
    );
  }

  return (
    <div className="student-db-layout">
      <header className="student-db-header">
        <div className="student-db-header__left">
          <Link to="/" className="student-db-header__brand">
            <img src="/logo-cropped.png" alt="OpenHW Studio" style={{ height: '65px', width: '130px', objectFit: 'contain' }} />
          </Link>
        </div>


        <div className="student-db-header__right">
          <button className="student-db-header__icon-btn" title="Notifications"><Bell size={16} /></button>
          <button
            onClick={() => {
              setComposerMode(activeTab === 'stream' ? 'notice' : 'assignment');
              setShowComposer(true);
            }}
            className="student-db-header__deploy-btn"
          >
            + New Post
          </button>
          <div
            onClick={() => navigate('/teacher/profile')}
            className="student-db-header__avatar"
            title="Teacher Profile"
          >
            {user?.image ? (
              <img src={user.image} alt={user?.name || 'Profile'} />
            ) : (
              <span>{avatarInitials}</span>
            )}
          </div>
        </div>
      </header>

      {/* ── Main body ── */}
      <div className="student-db-main-container">

        {/* ── Left Sidebar ── */}
        <aside className="student-db-sidebar">
          <div className="student-db-sidebar__top">
            <div className="student-db-profile-card">
              {user?.image ? (
                <img
                  src={user.image}
                  alt={user?.name || 'Profile'}
                  className="student-db-profile-card__monogram"
                  style={{ objectFit: 'cover' }}
                />
              ) : (
                <div className="student-db-profile-card__monogram">{avatarInitials}</div>
              )}
              <div className="student-db-profile-card__info">
                <span className="student-db-profile-card__title">{user?.name || 'Teacher'}</span>
                <span className="student-db-profile-card__sub">TEACHER · Authenticated</span>
              </div>
            </div>

            <button
              onClick={() => navigate('/teacher/dashboard')}
              className="student-db-sidebar__sim-btn"
              style={{ background: '#475569' }}
            >
              <ArrowLeft size={16} />
              Back to Dashboard
            </button>

            <nav className="student-db-sidebar__nav">
              <button onClick={() => navigate('/teacher/dashboard')} className="student-db-sidebar__link">
                <GraduationCap size={16} /> All Classes
              </button>
              <button onClick={() => navigate('/teacher/project-bank')} className="student-db-sidebar__link">
                <FolderKanban size={16} /> Project Bank
              </button>
              <button onClick={() => navigate('/simulator')} className="student-db-sidebar__link">
                <Layers size={16} /> Simulator
              </button>
            </nav>
          </div>

          <div className="student-db-sidebar__bottom">
            <nav className="student-db-sidebar__nav">
              <a href="https://openhw-studio.fossee.in/docs/" target="_blank" rel="noreferrer" className="student-db-sidebar__link">
                <FileText size={16} /> Docs
              </a>

              <button onClick={handleLogout} className="student-db-sidebar__link" style={{ color: '#ef4444' }}>Sign Out</button>
            </nav>
          </div>
        </aside>

        {/* ── Class Content Area ── */}
        <main className="student-db-content" style={{ overflowY: 'auto' }}>
          <section className="teacher-class-page teacher-class-page--shell">
            <TeacherClassHeader
              classroom={classroom}
              activeTab={activeTab}
              onTabChange={setActiveTab}
              classMenuRef={classMenuRef}
              showClassMenu={showClassMenu}
              onToggleClassMenu={() =>
                setShowClassMenu((currentState) => !currentState)
              }
              onOpenEditModal={openEditModal}
              onDeleteClass={handleDeleteClass}
              deletingClass={deletingClass}
            />

            <div
              className={`teacher-class-layout${activeTab === "stream" ? " is-stream" : ""}`}
            >
              <TeacherClassMainContent
                activeTab={activeTab}
                error={error}
                noticeInput={noticeInput}
                onNoticeInputChange={(event) => setNoticeInput(event.target.value)}
                onPostNotice={handlePostNotice}
                postingNotice={postingNotice}
                avatarInitials={avatarInitials}
                streamItems={streamItems}
                teacherName={user?.name || "Teacher"}
                classId={classId}
                onDeleteNotice={handleDeleteNotice}
                deletingNoticeId={deletingNoticeId}
                onAssignmentClick={(id) => {
                  setActiveTab("classwork");
                  handleSelectAssignment(id);
                }}
                onPreviewFile={setPreviewFile}
                assignments={assignments}
                assignmentMetrics={assignmentMetrics}
                studentsCount={students.length}
                activeAssignmentId={activeAssignmentId}
                onSelectAssignment={handleSelectAssignment}
                onDeleteAssignment={handleDeleteAssignment}
                deletingAssignmentId={deletingAssignmentId}
                submissionsState={submissionsState}
                classroom={classroom}
                user={user}
                students={students}
                removingStudentId={removingStudentId}
                peopleSearch={peopleSearch}
                onPeopleSearchChange={(event) =>
                  setPeopleSearch(event.target.value)
                }
                onRemoveStudent={handleRemoveStudent}
                markStats={markStats}
                adventureContent={adventureContent}
                studentAdventureProgress={studentAdventureProgress}
                classroomMaps={classroomMaps}
                loadingClassroomMaps={loadingClassroomMaps}
                onOpenCreateMap={handleOpenCreateMap}
                onOpenAssignModal={(tab = "public") => {
                  setAssignModalTab(tab);
                  setIsAssignMapModalOpen(true);
                }}
                onEditMap={handleEditMap}
                onDeleteMap={handleDeleteMap}
                onUnassignMap={handleUnassignMap}
                onOpenClassAdventure={() =>
                  navigate(`/adventure?classId=${encodeURIComponent(classId)}`)
                }
              />

              <TeacherClassSidebar
                codeMenuRef={codeMenuRef}
                showCodeMenu={showCodeMenu}
                onToggleCodeMenu={() =>
                  setShowCodeMenu((currentState) => !currentState)
                }
                onCopyClassCode={handleCopyClassCode}
                onShareClass={handleShareClass}
                onOpenLiveMeeting={handleOpenLiveMeeting}
                onEndLiveMeeting={handleEndLiveMeeting}
                activeLiveSession={activeLiveSession}
                endingLiveSession={endingLiveSession}
                classroom={classroom}
                assignments={assignments}
              />
            </div>

            <div className="teacher-fab">
              <button
                type="button"
                className="teacher-fab__trigger"
                aria-label="Open class composer"
                onClick={() => {
                  setComposerMode(
                    activeTab === "stream" ? "notice" : "assignment",
                  );
                  setShowComposer(true);
                }}
              >
                <Plus size={20} />
              </button>
            </div>
          </section>
        </main>
      </div>

      {info ? (
        <div className="teacher-toast" role="status">
          {info}
        </div>
      ) : null}

      {showProjectBankModal ? (
        <ProjectBankModal
          isOpen={showProjectBankModal}
          onClose={() => { setShowProjectBankModal(false); setProjectBankWorldId(null); }}
          onAddProject={handleAddProjectFromBank}
          selectedWorldId={projectBankWorldId}
        />
      ) : null}

      {showComposer ? (
        <TeacherComposerModal
          composerMode={composerMode}
          onComposerModeChange={setComposerMode}
          onClose={() => setShowComposer(false)}
          onCreateAssignment={handleCreateAssignment}
          assignmentForm={assignmentForm}
          onAssignmentInputChange={handleAssignmentInput}
          onAssignmentLinkChange={handleAssignmentLinkChange}
          onAddAssignmentLink={handleAddAssignmentLink}
          onRemoveAssignmentLink={handleRemoveAssignmentLink}
          assignmentFiles={assignmentFiles}
          onAssignmentFilesChange={handleAssignmentFilesChange}
          onRemoveAssignmentFile={handleRemoveAssignmentFile}
          postingAssignment={postingAssignment}
          onCreateNotice={handleCreateNoticeFromComposer}
          noticeForm={noticeForm}
          onNoticeInputChange={handleNoticeComposerInput}
          noticeFiles={noticeFiles}
          onNoticeFilesChange={handleNoticeFilesChange}
          onRemoveNoticeFile={handleRemoveNoticeFile}
          postingNotice={postingNotice}
        />
      ) : null}

      {isEditModalOpen ? (
        <TeacherEditClassModal
          editForm={editForm}
          onEditInputChange={handleEditInput}
          onImageUpload={handleEditImageUpload}
          onRemoveImage={() =>
            setEditForm((current) => ({ ...current, image: "" }))
          }
          onClose={() => setIsEditModalOpen(false)}
          onSubmit={handleUpdateClassroom}
          editError={editError}
          updatingClass={updatingClass}
        />
      ) : null}

      {previewFile ? (
        <ClassroomFilePreviewModal
          file={previewFile}
          onClose={() => setPreviewFile(null)}
        />
      ) : null}

      {activeAssignmentId ? (
        <TeacherAssignmentSubmissionsModal
          assignment={assignments.find((item) => item._id === activeAssignmentId) || null}
          classroomName={classroom?.name}
          submissionsState={submissionsState}
          onClose={() => {
            setActiveAssignmentId(null);
            setSubmissionsState({ loading: false, error: "", data: null });
          }}
          onPreviewFile={setPreviewFile}
        />
      ) : null}

      {isAdventureCreatorOpen ? (
        <AdventureCreatorModal
          isOpen={isAdventureCreatorOpen}
          onClose={() => {
            setIsAdventureCreatorOpen(false);
            setEditingAdventureMap(null);
          }}
          editingMap={editingAdventureMap}
          defaultClassroomId={classId}
          lockClassroom={true}
          onSaveSuccess={() => {
            setIsAdventureCreatorOpen(false);
            setEditingAdventureMap(null);
            loadClassroomMaps();
            setInfo("Class adventure map saved successfully!");
          }}
        />
      ) : null}

      {isAssignMapModalOpen ? (
        <AssignPublicMapModal
          isOpen={isAssignMapModalOpen}
          initialTab={assignModalTab}
          onClose={() => setIsAssignMapModalOpen(false)}
          classId={classId}
          classroomName={classroom?.name}
          assignedMapIds={classroomMaps.map((m) => m._id)}
          onMapAssigned={() => {
            loadClassroomMaps();
          }}
          onCreateNewMap={() => {
            setIsAssignMapModalOpen(false);
            handleOpenCreateMap();
          }}
        />
      ) : null}
    </div>
  );
}
