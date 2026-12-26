// =========================================================
// STATE
// =========================================================

const USER_NAME_KEY = "tasog_user_name";
const FAVORITES_KEY = "tasog_favorites";

let currentPath = "";
let currentItems = [];
let selectedFiles = [];
let pendingNameAction = null;
let sortColumn = "modified";
let sortDirection = "desc";
let typeFilter = "all";
let hoverPreviewEnabled = true;
let downloadHistoryItems = [];
let uploadHistoryItems = [];
let activeHistoryTab = "downloads";
let isUploading = false;
let favoritesMap = loadFavorites();

// =========================================================
// FAVORITES (LIQUID HEART STORAGE)
// =========================================================

function isRootParentFolder(item) {
    return item && item.type === "folder" && !String(item.path || "").includes("/");
}

function loadFavorites() {
    try {
        const raw = localStorage.getItem(FAVORITES_KEY);
        const parsed = raw ? JSON.parse(raw) : {};
        const map = new Map();

        if (Array.isArray(parsed)) {
            // Migrate legacy string-array format
            parsed.forEach(p => {
                if (typeof p === "string" && p.includes("/")) {
                    const name = p.split("/").pop() || p;
                    map.set(p, { path: p, name, type: "file", size: null, modified: new Date().toISOString(), uploader: "" });
                }
            });
        } else if (parsed && typeof parsed === "object") {
            Object.entries(parsed).forEach(([path, item]) => {
                if (item && !isRootParentFolder(item)) {
                    map.set(path, item);
                }
            });
        }

        return map;
    } catch {
        return new Map();
    }
}

function saveFavorites() {
    try {
        const obj = Object.fromEntries(favoritesMap.entries());
        localStorage.setItem(FAVORITES_KEY, JSON.stringify(obj));
    } catch {
        // Ignore storage errors.
    }
}

function toggleFavorite(item, button, event) {
    event?.stopPropagation();
    if (isRootParentFolder(item)) return;

    const willLike = !favoritesMap.has(item.path);
    if (willLike) {
        favoritesMap.set(item.path, {
            path: item.path,
            name: item.name,
            type: item.type,
            size: item.size ?? null,
            modified: item.modified,
            uploader: item.uploader || ""
        });
    } else {
        favoritesMap.delete(item.path);
    }
    saveFavorites();

    button.classList.toggle("liked", willLike);
    button.setAttribute("aria-pressed", willLike ? "true" : "false");

    if (willLike) {
        button.classList.remove("splashing");
        void button.offsetWidth;
        button.classList.add("splashing");

        const ripple = document.createElement("span");
        ripple.className = "heart-ripple";
        button.appendChild(ripple);
        setTimeout(() => ripple.remove(), 580);
        setTimeout(() => button.classList.remove("splashing"), 560);
    } else if (typeFilter === "fav") {
        renderFiles();
    }
}

// =========================================================
// TOAST NOTIFICATIONS
// =========================================================

function showToast(message, type = "info") {
    const container = document.getElementById("toastContainer");
    if (!container) return;

    const toast = document.createElement("div");
    toast.className = `toast ${type === "error" ? "toast-error" : type === "success" ? "toast-success" : ""}`;
    toast.textContent = message;
    container.appendChild(toast);

    setTimeout(() => {
        toast.style.opacity = "0";
        toast.style.transform = "translateY(8px)";
        toast.style.transition = "opacity 0.2s ease, transform 0.2s ease";
        setTimeout(() => toast.remove(), 220);
    }, 3200);
}

// =========================================================
// USER NAME (LOCAL STORAGE)
// =========================================================

function getStoredUserName() {
    try {
        return (localStorage.getItem(USER_NAME_KEY) || "").trim();
    } catch {
        return "";
    }
}

function setStoredUserName(name) {
    try {
        localStorage.setItem(USER_NAME_KEY, name);
    } catch {
        // Ignore storage errors.
    }
    updateUserDisplay();
}

function getInitials(name) {
    const parts = (name || "").trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return "?";
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function getAvatarGradient(name) {
    const palette = [
        "linear-gradient(135deg, #38bdf8, #6366f1)",
        "linear-gradient(135deg, #34d399, #059669)",
        "linear-gradient(135deg, #f472b6, #db2777)",
        "linear-gradient(135deg, #fbbf24, #d97706)",
        "linear-gradient(135deg, #a78bfa, #7c3aed)",
        "linear-gradient(135deg, #2dd4bf, #0284c7)",
        "linear-gradient(135deg, #fb7185, #e11d48)",
        "linear-gradient(135deg, #60a5fa, #4f46e5)"
    ];

    let hash = 0;
    const str = (name || "").trim().toLowerCase();
    for (let i = 0; i < str.length; i++) {
        hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
    }
    return palette[Math.abs(hash) % palette.length];
}

function updateUserDisplay() {
    const label = document.getElementById("currentUserName");
    const avatar = document.getElementById("userAvatar");
    const name = getStoredUserName();

    if (label) {
        label.textContent = name || "Not set";
    }
    if (avatar) {
        avatar.textContent = name ? getInitials(name) : "?";
        avatar.style.background = name ? getAvatarGradient(name) : "rgba(148, 163, 184, 0.35)";
    }
}

function setDialogOrigin(dialogEl, triggerEl) {
    if (!dialogEl) return;
    if (!triggerEl || typeof triggerEl.getBoundingClientRect !== "function") {
        dialogEl.style.transformOrigin = "center center";
        return;
    }

    const triggerRect = triggerEl.getBoundingClientRect();
    const cx = triggerRect.left + triggerRect.width / 2;
    const cy = triggerRect.top + triggerRect.height / 2;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const originX = Math.max(5, Math.min(95, (cx / vw) * 100));
    const originY = Math.max(5, Math.min(95, (cy / vh) * 100));

    dialogEl.style.transformOrigin = `${originX.toFixed(1)}% ${originY.toFixed(1)}%`;
}

function openNameModal(allowCancel = false, onComplete = null, triggerEl = null) {
    pendingNameAction = onComplete;

    const modal = document.getElementById("nameModal");
    const dialog = document.getElementById("nameDialog");
    const input = document.getElementById("userNameInput");
    const error = document.getElementById("nameModalError");
    const cancelBtn = document.getElementById("nameCancelButton");
    const title = document.getElementById("nameModalTitle");
    const subtitle = document.getElementById("nameModalSubtitle");

    setDialogOrigin(dialog, triggerEl);

    const existing = getStoredUserName();
    title.textContent = existing ? "Change Your Name" : "Welcome to TASOG File Server";
    subtitle.textContent = existing
        ? "Update the name used for your uploads and downloads in this browser."
        : "Enter your name once to continue. It will be saved in this browser for future visits.";

    input.value = existing;
    input.classList.remove("input-error");
    error.textContent = "";
    cancelBtn.style.display = allowCancel && existing ? "inline-flex" : "none";

    modal.classList.add("visible");
    modal.setAttribute("aria-hidden", "false");

    setTimeout(() => {
        input.focus();
        input.select();
    }, 60);
}

function closeNameModal() {
    if (!getStoredUserName()) return;

    const modal = document.getElementById("nameModal");
    modal.classList.remove("visible");
    modal.setAttribute("aria-hidden", "true");
    pendingNameAction = null;
}

function submitUserName(event) {
    event.preventDefault();

    const input = document.getElementById("userNameInput");
    const error = document.getElementById("nameModalError");
    const name = input.value.trim();

    if (!name) {
        input.classList.add("input-error");
        error.textContent = "Please enter your name.";
        input.focus();
        return;
    }

    if (name.length > 100) {
        input.classList.add("input-error");
        error.textContent = "Name must be 100 characters or fewer.";
        input.focus();
        return;
    }

    setStoredUserName(name);

    const modal = document.getElementById("nameModal");
    modal.classList.remove("visible");
    modal.setAttribute("aria-hidden", "true");

    const nextAction = pendingNameAction;
    pendingNameAction = null;
    if (typeof nextAction === "function") {
        nextAction();
    }
}

// =========================================================
// INITIAL LOAD & MICRO-INTERACTION SETUP
// =========================================================

function setupInspectDeterrent() {
    document.addEventListener("contextmenu", event => {
        event.preventDefault();
    });

    document.addEventListener("keydown", event => {
        const key = (event.key || "").toUpperCase();
        const ctrlOrMeta = event.ctrlKey || event.metaKey;

        if (
            key === "F12" ||
            (ctrlOrMeta && event.shiftKey && (key === "I" || key === "J" || key === "C")) ||
            (ctrlOrMeta && event.altKey && (key === "I" || key === "J" || key === "C")) ||
            (ctrlOrMeta && key === "U")
        ) {
            event.preventDefault();
            event.stopPropagation();
        }
    });

    const overlay = document.getElementById("devtoolsOverlay");
    const checkDevTools = () => {
        // Detect docked DevTools via outer vs inner viewport delta (with generous threshold to avoid zoom false positives)
        const widthDiff = window.outerWidth - window.innerWidth;
        const heightDiff = window.outerHeight - window.innerHeight;
        let isOpen = (window.outerWidth > 0 && widthDiff > 200) || (window.outerHeight > 0 && heightDiff > 220);

        // Also detect open Console via getter evaluation
        if (!isOpen) {
            let consoleTriggered = false;
            const probe = new Image();
            Object.defineProperty(probe, "id", {
                get() {
                    consoleTriggered = true;
                    return "";
                }
            });
            console.debug(probe);
            isOpen = consoleTriggered;
        }

        document.body.classList.toggle("devtools-open", isOpen);
        if (overlay) {
            overlay.classList.toggle("visible", isOpen);
            overlay.setAttribute("aria-hidden", isOpen ? "false" : "true");
        }
    };

    window.addEventListener("resize", checkDevTools);
    setInterval(checkDevTools, 1000);
    checkDevTools();
}

document.addEventListener("DOMContentLoaded", () => {
    setupInspectDeterrent();
    window.addEventListener("beforeunload", event => {
        if (!isUploading) return;
        event.preventDefault();
        event.returnValue = "";
    });
    ensureHeartGradientDefs();
    updateUserDisplay();

    if (!getStoredUserName()) {
        openNameModal(false);
    }

    setupPreviewToggle();
    setupSearchExpand();
    setupMagneticButtons();
    setupVelocityTilt();
    setupHoldToClear();
    updateFilterPill();

    window.addEventListener("resize", updateFilterPill);

    loadFiles();
    setupUpload();
});

function ensureHeartGradientDefs() {
    if (document.getElementById("liquidHeartDefs")) return;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.id = "liquidHeartDefs";
    svg.setAttribute("width", "0");
    svg.setAttribute("height", "0");
    svg.style.position = "absolute";
    svg.innerHTML = `
        <defs>
            <linearGradient id="liquidHeartGrad" x1="0" y1="1" x2="1" y2="0">
                <stop offset="0%" stop-color="#f43f5e"/>
                <stop offset="55%" stop-color="#ec4899"/>
                <stop offset="100%" stop-color="#fb7185"/>
            </linearGradient>
        </defs>
    `;
    document.body.appendChild(svg);
}

// 1. Toggle squash
function setupPreviewToggle() {
    const toggle = document.getElementById("previewToggle");
    const track = toggle?.closest(".squash-toggle")?.querySelector(".squash-track");
    if (!toggle || !track) return;

    hoverPreviewEnabled = toggle.checked;

    toggle.addEventListener("change", () => {
        hoverPreviewEnabled = toggle.checked;
        if (!hoverPreviewEnabled) hideFilePreview();

        track.classList.remove("is-squashing");
        void track.offsetWidth;
        track.classList.add("is-squashing");
        setTimeout(() => track.classList.remove("is-squashing"), 380);
    });
}

// 8. Search expand
function setupSearchExpand() {
    const field = document.getElementById("searchField");
    const trigger = document.getElementById("searchTrigger");
    const input = document.getElementById("search");
    if (!field || !trigger || !input) return;

    const expand = () => {
        field.classList.add("expanded");
        setTimeout(() => input.focus(), 60);
    };

    trigger.addEventListener("click", () => {
        if (field.classList.contains("expanded") && !input.value) {
            field.classList.remove("expanded");
        } else {
            expand();
        }
    });

    input.addEventListener("focus", () => field.classList.add("expanded"));
    input.addEventListener("blur", () => {
        if (!input.value.trim()) {
            field.classList.remove("expanded");
        }
    });
}

// 3. Magnetic buttons
function setupMagneticButtons() {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    document.querySelectorAll(".magnetic-btn").forEach(btn => {
        btn.addEventListener("mousemove", event => {
            if (btn.disabled) return;
            const rect = btn.getBoundingClientRect();
            const offsetX = ((event.clientX - rect.left) / rect.width - 0.5) * 8;
            const offsetY = ((event.clientY - rect.top) / rect.height - 0.5) * 6;
            btn.style.transform = `translate3d(${offsetX.toFixed(1)}px, ${offsetY.toFixed(1)}px, 0)`;
        });

        btn.addEventListener("mouseleave", () => {
            btn.style.transform = "";
        });
    });
}

// 9. Velocity tilt on file list scroll
function setupVelocityTilt() {
    const list = document.getElementById("fileList");
    if (!list || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    let lastScrollTop = 0;
    let lastTime = performance.now();
    let resetTimer = null;

    list.addEventListener("scroll", () => {
        const now = performance.now();
        const dt = Math.max(12, now - lastTime);
        const dy = list.scrollTop - lastScrollTop;
        lastScrollTop = list.scrollTop;
        lastTime = now;

        const velocity = dy / dt;
        const tiltDeg = Math.max(-4.5, Math.min(4.5, velocity * 2.2));

        const rows = list.querySelectorAll(".file-row:not(.file-row-header)");
        rows.forEach(row => {
            row.style.transform = `rotateX(${tiltDeg.toFixed(2)}deg)`;
        });

        clearTimeout(resetTimer);
        resetTimer = setTimeout(() => {
            rows.forEach(row => {
                row.style.transform = "";
            });
        }, 120);
    }, { passive: true });
}

// 2. Hold to confirm (clear upload queue)
function setupHoldToClear() {
    const btn = document.getElementById("holdClearBtn");
    if (!btn) return;

    const fill = btn.querySelector(".hold-fill");
    const label = btn.querySelector(".hold-label");
    const durationMs = 650;
    let rafId = null;
    let startTime = 0;

    const cancelHold = () => {
        if (rafId) {
            cancelAnimationFrame(rafId);
            rafId = null;
        }
        fill.style.width = "0%";
        label.textContent = "Hold to Clear";
    };

    const tick = now => {
        const elapsed = now - startTime;
        const pct = Math.min(100, (elapsed / durationMs) * 100);
        fill.style.width = `${pct.toFixed(1)}%`;

        if (pct >= 100) {
            rafId = null;
            selectedFiles = [];
            updateUploadUI();
            fill.style.width = "0%";
            label.textContent = "Hold to Clear";
            showToast("Upload queue cleared.", "info");
            return;
        }

        rafId = requestAnimationFrame(tick);
    };

    btn.addEventListener("pointerdown", () => {
        if (selectedFiles.length === 0) return;
        startTime = performance.now();
        label.textContent = "Keep holding...";
        rafId = requestAnimationFrame(tick);
    });

    btn.addEventListener("pointerup", cancelHold);
    btn.addEventListener("pointerleave", cancelHold);
    btn.addEventListener("pointercancel", cancelHold);
}

// 4. Tap pill glide
function setTypeFilter(filter, tabBtn) {
    typeFilter = filter;
    document.querySelectorAll(".filter-tab").forEach(btn => {
        btn.classList.toggle("active", btn === tabBtn);
    });
    updateFilterPill();
    renderFiles();
}

function updateFilterPill() {
    const tabsContainer = document.getElementById("filterTabs");
    const activeTab = tabsContainer?.querySelector(".filter-tab.active");
    const pill = document.getElementById("tabGlidePill");
    if (!tabsContainer || !activeTab || !pill) return;

    const left = activeTab.offsetLeft - 3;
    pill.style.width = `${activeTab.offsetWidth}px`;
    pill.style.transform = `translateX(${left}px)`;
}

// =========================================================
// LOAD FILES & SKELETON HANDOFF
// =========================================================

function renderSkeletonRows() {
    const list = document.getElementById("fileList");
    const rows = Array.from({ length: 7 }, (_, i) => `
        <div class="skeleton-row">
            <div class="skeleton-name">
                <div class="skeleton-block skeleton-icon"></div>
                <div class="skeleton-block" style="width:${48 + (i % 3) * 16}%"></div>
            </div>
            <div class="skeleton-block size" style="width:60%"></div>
            <div class="skeleton-block modified" style="width:82%"></div>
            <div class="skeleton-block uploader-column" style="width:65%"></div>
            <div class="skeleton-block" style="width:78%"></div>
        </div>
    `).join("");

    list.classList.remove("is-handoff");
    list.innerHTML = rows;
}

async function loadFiles(path = currentPath) {
    currentPath = path;
    document.body.classList.add("is-busy");
    renderSkeletonRows();

    try {
        const response = await fetch("/api/files?path=" + encodeURIComponent(currentPath));
        if (!response.ok) throw new Error("Unable to load files.");

        currentItems = await response.json();
        renderBreadcrumb();
        renderFiles(true);
    } catch {
        document.getElementById("fileList").innerHTML = `<div class="empty">Unable to load files.</div>`;
    } finally {
        document.body.classList.remove("is-busy");
    }
}

// =========================================================
// BREADCRUMB
// =========================================================

function renderBreadcrumb() {
    const breadcrumb = document.getElementById("breadcrumb");
    breadcrumb.innerHTML = "";

    const home = document.createElement("button");
    home.textContent = "Home";
    home.onclick = () => loadFiles("");
    breadcrumb.appendChild(home);

    if (!currentPath) return;

    const parts = currentPath.split("/").filter(Boolean);
    let accumulated = "";

    parts.forEach(part => {
        const separator = document.createElement("span");
        separator.textContent = "›";
        separator.className = "muted";
        breadcrumb.appendChild(separator);

        accumulated += (accumulated ? "/" : "") + part;

        const button = document.createElement("button");
        button.textContent = part;
        const target = accumulated;
        button.onclick = () => loadFiles(target);
        breadcrumb.appendChild(button);
    });
}

// =========================================================
// FILE PREVIEW (ORIGIN-AWARE)
// =========================================================

let previewTimeout = null;

function isImageFile(name) {
    const extension = name.split(".").pop().toLowerCase();
    return ["jpg", "jpeg", "png", "gif", "webp", "bmp", "svg"].includes(extension);
}

function isTextFile(name) {
    const extension = name.split(".").pop().toLowerCase();
    return ["txt", "csv", "json", "xml", "log", "md"].includes(extension);
}

function showFilePreview(item, element) {
    if (!hoverPreviewEnabled || item.type !== "file") return;
    if (!isImageFile(item.name) && !isTextFile(item.name)) return;

    clearTimeout(previewTimeout);

    previewTimeout = setTimeout(async () => {
        const popup = document.getElementById("previewPopup");
        popup.innerHTML = "";

        const title = document.createElement("div");
        title.className = "preview-title";
        title.textContent = item.name;
        popup.appendChild(title);

        if (isImageFile(item.name)) {
            const image = document.createElement("img");
            image.className = "preview-image";
            image.src = "/api/image-preview?path=" + encodeURIComponent(item.path);
            image.alt = item.name;
            popup.appendChild(image);

            positionPreview(popup, element);
            popup.classList.add("visible");
            return;
        }

        if (isTextFile(item.name)) {
            const text = document.createElement("pre");
            text.className = "preview-text";
            text.textContent = "Loading preview...";
            popup.appendChild(text);

            positionPreview(popup, element);
            popup.classList.add("visible");

            try {
                const response = await fetch("/api/preview?path=" + encodeURIComponent(item.path));
                if (!response.ok) throw new Error();
                const content = await response.text();
                text.textContent = content || "File is empty.";
            } catch {
                text.textContent = "Preview unavailable.";
            }
        }
    }, 220);
}

function positionPreview(popup, element) {
    const rect = element.getBoundingClientRect();
    const popupWidth = 360;

    let left = rect.right + 12;
    let top = rect.top;
    let originX = "left";

    if (left + popupWidth > window.innerWidth - 15) {
        left = rect.left - popupWidth - 12;
        originX = "right";
    }
    if (left < 15) left = 15;

    const popupHeight = popup.offsetHeight || 300;
    if (top + popupHeight > window.innerHeight - 15) {
        top = window.innerHeight - popupHeight - 15;
    }
    if (top < 15) top = 15;

    popup.style.transformOrigin = `${originX} top`;
    popup.style.left = `${left}px`;
    popup.style.top = `${top}px`;
}

function hideFilePreview() {
    clearTimeout(previewTimeout);
    document.getElementById("previewPopup")?.classList.remove("visible");
}

// =========================================================
// RENDER FILES
// =========================================================

function renderFiles(withHandoff = false) {
    const list = document.getElementById("fileList");
    const summaryEl = document.getElementById("folderSummary");
    const search = document.getElementById("search").value.toLowerCase();

    const sourceItems = typeFilter === "fav"
        ? [...favoritesMap.values()]
        : currentItems;

    const items = sourceItems.filter(item => {
        if (!item.name.toLowerCase().includes(search)) return false;
        if (typeFilter === "folder") return item.type === "folder";
        if (typeFilter === "file") return item.type === "file";
        return true;
    });

    const dirMultiplier = sortDirection === "asc" ? 1 : -1;

    items.sort((a, b) => {
        if (a.type === "folder" && b.type !== "folder") return -1;
        if (a.type !== "folder" && b.type === "folder") return 1;

        let cmp = 0;
        if (sortColumn === "modified") {
            cmp = new Date(a.modified).getTime() - new Date(b.modified).getTime();
        } else if (sortColumn === "size") {
            cmp = (a.size || 0) - (b.size || 0);
        } else if (sortColumn === "uploader") {
            cmp = (a.uploader || "").localeCompare(b.uploader || "");
        } else {
            cmp = a.name.localeCompare(b.name);
        }

        if (cmp === 0) return a.name.localeCompare(b.name);
        return cmp * dirMultiplier;
    });

    if (summaryEl) {
        const totalBytes = items.reduce((sum, item) => sum + (item.size || 0), 0);
        summaryEl.textContent = items.length === 0
            ? "0 items"
            : `${items.length} item${items.length === 1 ? "" : "s"}${totalBytes > 0 ? ` · ${formatSize(totalBytes)}` : ""}`;
    }

    list.classList.toggle("is-handoff", withHandoff);

    if (items.length === 0) {
        list.innerHTML = `<div class="empty">${typeFilter === "fav" ? "No liked items yet." : "No files or folders found."}</div>`;
        return;
    }

    const renderSortHeader = (column, label, extraClass = "") => {
        const isActive = sortColumn === column;
        const arrow = isActive ? (sortDirection === "asc" ? "▲" : "▼") : "";
        return `
            <div class="${extraClass}">
                <button type="button"
                        class="sort-button ${isActive ? "active" : ""}"
                        onclick="setSort('${column}')">
                    <span>${label}</span>
                    ${arrow ? `<span class="sort-arrow">${arrow}</span>` : ""}
                </button>
            </div>
        `;
    };

    list.innerHTML = `
        <div class="file-row file-row-header">
            ${renderSortHeader("name", "Name")}
            ${renderSortHeader("size", "Size", "size")}
            ${renderSortHeader("modified", "Modified", "modified")}
            ${renderSortHeader("uploader", "Uploaded By", "uploader-column")}
            <div style="text-align:right;">Action</div>
        </div>
    `;

    items.forEach((item, index) => {
        const isUploadsFolder =
            item.type === "folder" &&
            item.path.toLowerCase() === "uploads";

        const canLike = !isRootParentFolder(item);
        const isLiked = canLike && favoritesMap.has(item.path);
        const row = document.createElement("div");
        row.className = isUploadsFolder ? "file-row file-row-uploads" : "file-row";
        if (withHandoff) {
            row.style.animationDelay = `${Math.min(index * 18, 220)}ms`;
        }

        const icon = isUploadsFolder
            ? getUploadsFolderIcon()
            : item.type === "folder"
                ? getFolderIcon(item)
                : getFileIcon(item.name);

        const size = item.type === "folder" ? "—" : formatSize(item.size);
        const modified = new Date(item.modified).toLocaleString();
        const action = item.type === "folder" ? "Open" : "Download";
        const actionIcon = item.type === "folder"
            ? `<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>`
            : `<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`;

        const parentFolder = item.path.includes("/")
            ? item.path.slice(0, item.path.lastIndexOf("/"))
            : "";

        const mobileMeta = item.type === "folder"
            ? modified
            : `${size} · ${modified}${item.uploader ? ` · ${item.uploader}` : ""}`;

        const heartHtml = canLike
            ? `<button type="button"
                        class="heart-button ${isLiked ? "liked" : ""}"
                        title="${isLiked ? "Remove from liked" : "Like item"}"
                        aria-pressed="${isLiked ? "true" : "false"}">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path class="heart-liquid" d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>
                        <path class="heart-outline" d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>
                    </svg>
                </button>`
            : "";

        row.innerHTML = `
            <div class="file-name">
                <button class="item-name-button" title="${escapeHtml(item.path)}">
                    <span class="icon">${icon}</span>
                    <span class="file-name-wrap">
                        <span class="file-name-text">${escapeHtml(item.name)}</span>
                        ${typeFilter === "fav" && parentFolder ? `<span class="liked-path">${escapeHtml(parentFolder)}</span>` : ""}
                        <span class="mobile-meta">${escapeHtml(mobileMeta)}</span>
                    </span>
                    ${isUploadsFolder ? '<span class="uploads-tag">User Uploads</span>' : ""}
                </button>
            </div>

            <div class="size muted">${size}</div>
            <div class="modified muted">${modified}</div>
            <div class="uploader-column muted">${item.uploader ? escapeHtml(item.uploader) : "—"}</div>

            <div class="row-actions">
                ${heartHtml}
                <button class="file-action">${actionIcon}<span>${action}</span></button>
            </div>
        `;

        const actionButton = row.querySelector(".file-action");
        const nameButton = row.querySelector(".item-name-button");
        const heartButton = row.querySelector(".heart-button");

        if (heartButton) {
            heartButton.addEventListener("click", event => toggleFavorite(item, heartButton, event));
        }

        if (item.type === "file") {
            nameButton.addEventListener("mouseenter", () => showFilePreview(item, nameButton));
            nameButton.addEventListener("mouseleave", hideFilePreview);
        }

        if (item.type === "folder") {
            nameButton.onclick = () => loadFiles(item.path);
            actionButton.onclick = () => loadFiles(item.path);
        } else {
            nameButton.onclick = () => downloadFile(item.path, nameButton);
            actionButton.onclick = () => downloadFile(item.path, actionButton);
        }

        list.appendChild(row);
    });
}

// =========================================================
// SORTING
// =========================================================

function setSort(column) {
    if (sortColumn === column) {
        sortDirection = sortDirection === "asc" ? "desc" : "asc";
    } else {
        sortColumn = column;
        sortDirection = (column === "modified" || column === "size") ? "desc" : "asc";
    }
    renderFiles();
}

// =========================================================
// DOWNLOAD & ORIGIN-AWARE HISTORY MODAL
// =========================================================

async function downloadFile(path, triggerEl = null) {
    const downloader = getStoredUserName();

    if (!downloader) {
        openNameModal(false, () => downloadFile(path, triggerEl), triggerEl);
        return;
    }

    const url =
        "/api/download?path=" +
        encodeURIComponent(path) +
        "&downloader=" +
        encodeURIComponent(downloader);

    try {
        const probe = await fetch(url, { method: "HEAD" });
        if (!probe.ok) {
            showToast(`Download unavailable (HTTP ${probe.status}).`, "error");
            return;
        }
    } catch {
        showToast("Unable to reach the server.", "error");
        return;
    }

    const link = document.createElement("a");
    link.href = url;
    link.download = "";
    document.body.appendChild(link);
    link.click();
    link.remove();

    showToast("Download started.", "success");
}

async function showDownloadHistory(triggerEl = null) {
    const modal = document.getElementById("downloadHistoryModal");
    const dialog = document.getElementById("historyDialog");
    const content = document.getElementById("downloadHistoryContent");
    const searchInput = document.getElementById("historySearch");

    setDialogOrigin(dialog, triggerEl);

    if (searchInput) searchInput.value = "";
    modal.classList.add("visible");
    modal.setAttribute("aria-hidden", "false");
    content.innerHTML = `<div class="history-empty">Loading...</div>`;

    requestAnimationFrame(updateHistoryPill);

    try {
        const [dlRes, ulRes] = await Promise.all([
            fetch("/api/download-history"),
            fetch("/api/upload-history")
        ]);

        if (!dlRes.ok || !ulRes.ok) throw new Error("Could not load transfer history.");

        const [dlData, ulData] = await Promise.all([dlRes.json(), ulRes.json()]);
        downloadHistoryItems = Array.isArray(dlData) ? dlData : [];
        uploadHistoryItems = Array.isArray(ulData) ? ulData : [];
        renderDownloadHistory();
    } catch (error) {
        content.innerHTML = `
            <div class="history-empty">
                ${escapeHtml(error.message || "Could not load transfer history.")}
            </div>
        `;
    }
}

function setHistoryTab(tab, tabBtn) {
    activeHistoryTab = tab;
    document.querySelectorAll("#historyTabs .filter-tab").forEach(btn => {
        btn.classList.toggle("active", btn === tabBtn);
    });
    updateHistoryPill();
    renderDownloadHistory();
}

function updateHistoryPill() {
    const tabsContainer = document.getElementById("historyTabs");
    const activeTab = tabsContainer?.querySelector(".filter-tab.active");
    const pill = document.getElementById("historyGlidePill");
    if (!tabsContainer || !activeTab || !pill) return;

    const left = activeTab.offsetLeft - 3;
    pill.style.width = `${activeTab.offsetWidth}px`;
    pill.style.transform = `translateX(${left}px)`;
}

function renderDownloadHistory() {
    const content = document.getElementById("downloadHistoryContent");
    const filter = (document.getElementById("historySearch")?.value || "").trim().toLowerCase();
    const isDownloads = activeHistoryTab === "downloads";
    const source = isDownloads ? downloadHistoryItems : uploadHistoryItems;
    const userLabel = isDownloads ? "Downloader" : "Uploader";

    const filtered = !filter
        ? source
        : source.filter(entry => {
            const user = isDownloads ? entry.downloader : entry.uploader;
            return (entry.fileName || "").toLowerCase().includes(filter) ||
                (user || "").toLowerCase().includes(filter) ||
                (entry.ipAddress || "").toLowerCase().includes(filter) ||
                (entry.deviceName || "").toLowerCase().includes(filter);
        });

    if (!filtered.length) {
        content.innerHTML = `
            <div class="history-empty">
                ${source.length ? "No matching records." : `No ${activeHistoryTab} have been recorded yet.`}
            </div>
        `;
        return;
    }

    const rows = filtered.map(entry => {
        const user = isDownloads ? entry.downloader : entry.uploader;
        const time = isDownloads ? entry.downloadedAt : entry.uploadedAt;
        return `
            <tr>
                <td>${escapeHtml(entry.fileName || "")}</td>
                <td>${escapeHtml(user || "")}</td>
                <td>${escapeHtml(new Date(time).toLocaleString())}</td>
                <td>${escapeHtml(entry.ipAddress || "Unknown")}</td>
                <td>${escapeHtml(entry.deviceName || "Unknown")}</td>
            </tr>
        `;
    }).join("");

    content.innerHTML = `
        <table class="history-table">
            <thead>
                <tr>
                    <th>File Name</th>
                    <th>${userLabel}</th>
                    <th>Time</th>
                    <th>IP Address</th>
                    <th>Device Name</th>
                </tr>
            </thead>
            <tbody>${rows}</tbody>
        </table>
    `;
}

function closeDownloadHistory() {
    const modal = document.getElementById("downloadHistoryModal");
    modal.classList.remove("visible");
    modal.setAttribute("aria-hidden", "true");
}

document.addEventListener("keydown", event => {
    if (event.key === "Escape") {
        closeDownloadHistory();
        closeNameModal();
    }
});

document.getElementById("downloadHistoryModal")?.addEventListener("click", event => {
    if (event.target.id === "downloadHistoryModal") {
        closeDownloadHistory();
    }
});

document.getElementById("nameModal")?.addEventListener("click", event => {
    if (event.target.id === "nameModal") {
        closeNameModal();
    }
});

// =========================================================
// GLASSY FILE ICONS
// =========================================================

function getFolderIcon(item) {
    const isRootFolder = item && !item.path.includes("/");
    if (isRootFolder) {
        const key = item.name.trim().toLowerCase();
        const rootFolderIcons = {
            database: [
                "badge-db",
                `<svg viewBox="0 0 24 24"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/></svg>`
            ],
            projects: [
                "badge-code",
                `<svg viewBox="0 0 24 24"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/><line x1="14" y1="4" x2="10" y2="20"/></svg>`
            ],
            others: [
                "badge-others",
                `<svg viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>`
            ],
            documents: [
                "badge-doc",
                `<svg viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>`
            ],
            softwares: [
                "badge-app",
                `<svg viewBox="0 0 24 24"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>`
            ],
            drivers: [
                "badge-driver",
                `<svg viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9" y="9" width="6" height="6"/><line x1="9" y1="2" x2="9" y2="6"/><line x1="15" y1="2" x2="15" y2="6"/><line x1="9" y1="18" x2="9" y2="22"/><line x1="15" y1="18" x2="15" y2="22"/><line x1="2" y1="9" x2="6" y2="9"/><line x1="2" y1="15" x2="6" y2="15"/><line x1="18" y1="9" x2="22" y2="9"/><line x1="18" y1="15" x2="22" y2="15"/></svg>`
            ]
        };

        const match = rootFolderIcons[key];
        if (match) {
            const [badgeClass, svg] = match;
            return `<span class="file-badge ${badgeClass}" aria-hidden="true">${svg}</span>`;
        }
    }

    return `
        <span class="file-badge badge-folder" aria-hidden="true">
            <svg viewBox="0 0 24 24">
                <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/>
            </svg>
        </span>
    `;
}

function getUploadsFolderIcon() {
    return `
        <span class="file-badge badge-uploads" aria-hidden="true">
            <svg viewBox="0 0 24 24">
                <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/>
                <polyline points="9.5 14 12 11.5 14.5 14"/>
                <line x1="12" y1="11.5" x2="12" y2="16.5"/>
            </svg>
        </span>
    `;
}

function getFileIcon(name) {
    const parts = name.split(".");
    const extension = parts.length > 1 ? parts.pop().toLowerCase() : "";

    const svgs = {
        doc: `<svg viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>`,
        sheet: `<svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="3" y1="15" x2="21" y2="15"/><line x1="9" y1="9" x2="9" y2="21"/></svg>`,
        slide: `<svg viewBox="0 0 24 24"><rect x="2" y="4" width="20" height="14" rx="2"/><line x1="12" y1="18" x2="12" y2="22"/><line x1="8" y1="22" x2="16" y2="22"/><polygon points="10 8 15 11 10 14 10 8"/></svg>`,
        image: `<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M21 16l-5-5L5 20"/></svg>`,
        video: `<svg viewBox="0 0 24 24"><rect x="2" y="5" width="15" height="14" rx="2"/><polygon points="17 9 22 6 22 18 17 15 17 9"/></svg>`,
        audio: `<svg viewBox="0 0 24 24"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`,
        archive: `<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9"/><line x1="10" y1="13" x2="14" y2="13"/></svg>`,
        code: `<svg viewBox="0 0 24 24"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>`,
        app: `<svg viewBox="0 0 24 24"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>`,
        backup: `<svg viewBox="0 0 24 24"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><polyline points="3 3 3 8 8 8"/><polyline points="12 7 12 12 15 14"/></svg>`,
        db: `<svg viewBox="0 0 24 24"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/></svg>`,
        security: `<svg viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><polyline points="9 12 11 14 15 10"/></svg>`,
        font: `<svg viewBox="0 0 24 24"><polyline points="4 7 4 4 20 4 20 7"/><line x1="9" y1="20" x2="15" y2="20"/><line x1="12" y1="4" x2="12" y2="20"/></svg>`,
        design: `<svg viewBox="0 0 24 24"><path d="M12 19l7-7 3 3-7 7-3-3z"/><path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z"/><path d="M2 2l7.586 7.586"/></svg>`,
        file: `<svg viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`
    };

    const categories = {
        pdf: ["badge-pdf", svgs.doc],
        epub: ["badge-pdf", svgs.doc],
        doc: ["badge-doc", svgs.doc],
        docx: ["badge-doc", svgs.doc],
        rtf: ["badge-doc", svgs.doc],
        odt: ["badge-doc", svgs.doc],
        pages: ["badge-doc", svgs.doc],
        xls: ["badge-sheet", svgs.sheet],
        xlsx: ["badge-sheet", svgs.sheet],
        csv: ["badge-sheet", svgs.sheet],
        ods: ["badge-sheet", svgs.sheet],
        numbers: ["badge-sheet", svgs.sheet],
        ppt: ["badge-slide", svgs.slide],
        pptx: ["badge-slide", svgs.slide],
        odp: ["badge-slide", svgs.slide],
        keynote: ["badge-slide", svgs.slide],
        jpg: ["badge-image", svgs.image],
        jpeg: ["badge-image", svgs.image],
        png: ["badge-image", svgs.image],
        gif: ["badge-image", svgs.image],
        webp: ["badge-image", svgs.image],
        bmp: ["badge-image", svgs.image],
        svg: ["badge-image", svgs.image],
        ico: ["badge-image", svgs.image],
        tif: ["badge-image", svgs.image],
        tiff: ["badge-image", svgs.image],
        heic: ["badge-image", svgs.image],
        heif: ["badge-image", svgs.image],
        raw: ["badge-image", svgs.image],
        mp4: ["badge-video", svgs.video],
        mkv: ["badge-video", svgs.video],
        avi: ["badge-video", svgs.video],
        mov: ["badge-video", svgs.video],
        webm: ["badge-video", svgs.video],
        wmv: ["badge-video", svgs.video],
        flv: ["badge-video", svgs.video],
        m4v: ["badge-video", svgs.video],
        "3gp": ["badge-video", svgs.video],
        mp3: ["badge-audio", svgs.audio],
        wav: ["badge-audio", svgs.audio],
        flac: ["badge-audio", svgs.audio],
        aac: ["badge-audio", svgs.audio],
        ogg: ["badge-audio", svgs.audio],
        m4a: ["badge-audio", svgs.audio],
        wma: ["badge-audio", svgs.audio],
        opus: ["badge-audio", svgs.audio],
        zip: ["badge-archive", svgs.archive],
        rar: ["badge-archive", svgs.archive],
        "7z": ["badge-archive", svgs.archive],
        tar: ["badge-archive", svgs.archive],
        gz: ["badge-archive", svgs.archive],
        tgz: ["badge-archive", svgs.archive],
        bz2: ["badge-archive", svgs.archive],
        xz: ["badge-archive", svgs.archive],
        cab: ["badge-archive", svgs.archive],
        bak: ["badge-backup", svgs.backup],
        bkp: ["badge-backup", svgs.backup],
        old: ["badge-backup", svgs.backup],
        orig: ["badge-backup", svgs.backup],
        tmp: ["badge-backup", svgs.backup],
        trn: ["badge-backup", svgs.backup],
        dmp: ["badge-backup", svgs.backup],
        sql: ["badge-db", svgs.db],
        db: ["badge-db", svgs.db],
        sqlite: ["badge-db", svgs.db],
        sqlite3: ["badge-db", svgs.db],
        mdf: ["badge-db", svgs.db],
        ldf: ["badge-db", svgs.db],
        mdb: ["badge-db", svgs.db],
        accdb: ["badge-db", svgs.db],
        pfx: ["badge-security", svgs.security],
        cer: ["badge-security", svgs.security],
        crt: ["badge-security", svgs.security],
        pem: ["badge-security", svgs.security],
        key: ["badge-security", svgs.security],
        pub: ["badge-security", svgs.security],
        p12: ["badge-security", svgs.security],
        ttf: ["badge-font", svgs.font],
        otf: ["badge-font", svgs.font],
        woff: ["badge-font", svgs.font],
        woff2: ["badge-font", svgs.font],
        eot: ["badge-font", svgs.font],
        psd: ["badge-design", svgs.design],
        ai: ["badge-design", svgs.design],
        fig: ["badge-design", svgs.design],
        xd: ["badge-design", svgs.design],
        sketch: ["badge-design", svgs.design],
        dwg: ["badge-design", svgs.design],
        dxf: ["badge-design", svgs.design],
        stl: ["badge-design", svgs.design],
        obj: ["badge-design", svgs.design],
        js: ["badge-code", svgs.code],
        jsx: ["badge-code", svgs.code],
        ts: ["badge-code", svgs.code],
        tsx: ["badge-code", svgs.code],
        vue: ["badge-code", svgs.code],
        svelte: ["badge-code", svgs.code],
        cs: ["badge-code", svgs.code],
        cshtml: ["badge-code", svgs.code],
        razor: ["badge-code", svgs.code],
        csproj: ["badge-code", svgs.code],
        sln: ["badge-code", svgs.code],
        py: ["badge-code", svgs.code],
        php: ["badge-code", svgs.code],
        rb: ["badge-code", svgs.code],
        go: ["badge-code", svgs.code],
        rs: ["badge-code", svgs.code],
        java: ["badge-code", svgs.code],
        kt: ["badge-code", svgs.code],
        c: ["badge-code", svgs.code],
        cpp: ["badge-code", svgs.code],
        h: ["badge-code", svgs.code],
        hpp: ["badge-code", svgs.code],
        html: ["badge-code", svgs.code],
        htm: ["badge-code", svgs.code],
        css: ["badge-code", svgs.code],
        json: ["badge-code", svgs.code],
        xml: ["badge-code", svgs.code],
        yml: ["badge-code", svgs.code],
        yaml: ["badge-code", svgs.code],
        toml: ["badge-code", svgs.code],
        ini: ["badge-code", svgs.code],
        cfg: ["badge-code", svgs.code],
        conf: ["badge-code", svgs.code],
        config: ["badge-code", svgs.code],
        env: ["badge-code", svgs.code],
        ps1: ["badge-code", svgs.code],
        sh: ["badge-code", svgs.code],
        bat: ["badge-code", svgs.code],
        cmd: ["badge-code", svgs.code],
        exe: ["badge-app", svgs.app],
        msi: ["badge-app", svgs.app],
        apk: ["badge-app", svgs.app],
        dmg: ["badge-app", svgs.app],
        iso: ["badge-app", svgs.app],
        img: ["badge-app", svgs.app],
        vhd: ["badge-app", svgs.app],
        vhdx: ["badge-app", svgs.app],
        vmdk: ["badge-app", svgs.app],
        txt: ["badge-text", svgs.doc],
        log: ["badge-text", svgs.doc],
        md: ["badge-text", svgs.doc]
    };

    const match = categories[extension];
    if (match) {
        const [badgeClass, svg] = match;
        return `<span class="file-badge ${badgeClass}" aria-hidden="true">${svg}</span>`;
    }

    const fallbackContent = extension && extension.length <= 4
        ? `<span class="file-ext-tag">${escapeHtml(extension)}</span>`
        : svgs.file;

    return `<span class="file-badge" aria-hidden="true">${fallbackContent}</span>`;
}

// =========================================================
// SIZE & ESCAPE
// =========================================================

function formatSize(bytes) {
    if (!bytes) return "0 B";
    const units = ["B", "KB", "MB", "GB", "TB"];
    const index = Math.floor(Math.log(bytes) / Math.log(1024));
    return (bytes / Math.pow(1024, index)).toFixed(index === 0 ? 0 : 1) + " " + units[index];
}

function escapeHtml(value) {
    return String(value)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#039;");
}

// =========================================================
// UPLOAD & BUTTON-TO-PROGRESS
// =========================================================

function setupUpload() {
    const input = document.getElementById("fileInput");
    const folderInput = document.getElementById("folderInput");
    const chooseButton = document.getElementById("chooseButton");
    const chooseFolderButton = document.getElementById("chooseFolderButton");
    const dropZone = document.getElementById("dropZone");
    const button = document.getElementById("uploadButton");

    chooseButton.addEventListener("click", event => {
        event.stopPropagation();
        input.click();
    });

    chooseFolderButton.addEventListener("click", event => {
        event.stopPropagation();
        folderInput.click();
    });

    folderInput.addEventListener("change", () => {
        appendSelectedFiles(Array.from(folderInput.files));
        folderInput.value = "";
        updateUploadUI();
    });

    input.addEventListener("change", () => {
        appendSelectedFiles(Array.from(input.files));
        input.value = "";
        updateUploadUI();
    });

    dropZone.addEventListener("dragover", event => {
        event.preventDefault();
        dropZone.classList.add("dragover");
    });

    dropZone.addEventListener("dragleave", () => {
        dropZone.classList.remove("dragover");
    });

    dropZone.addEventListener("drop", event => {
        event.preventDefault();
        dropZone.classList.remove("dragover");
        appendSelectedFiles(Array.from(event.dataTransfer.files));
        updateUploadUI();
    });

    button.addEventListener("click", () => uploadFiles(button));
}

function appendSelectedFiles(files) {
    const existingKeys = new Set(
        selectedFiles.map(file =>
            `${file.webkitRelativePath || file.name}|${file.size}|${file.lastModified}`
        )
    );

    for (const file of files) {
        const key = `${file.webkitRelativePath || file.name}|${file.size}|${file.lastModified}`;
        if (!existingKeys.has(key)) {
            selectedFiles.push(file);
            existingKeys.add(key);
        }
    }
}

function updateUploadUI() {
    const selectedFilesContainer = document.getElementById("selectedFiles");
    const header = document.getElementById("selectedFilesHeader");
    const countLabel = document.getElementById("selectedCountLabel");
    const button = document.getElementById("uploadButton");

    if (selectedFiles.length === 0) {
        if (header) header.style.display = "none";
        selectedFilesContainer.innerHTML = `<div class="no-files">No files selected</div>`;
        button.disabled = true;
        return;
    }

    if (header) {
        header.style.display = "flex";
        countLabel.textContent = `${selectedFiles.length} file${selectedFiles.length === 1 ? "" : "s"} queued`;
    }

    selectedFilesContainer.innerHTML = "";

    selectedFiles.forEach((file, index) => {
        const item = document.createElement("div");
        item.className = "selected-file";

        item.innerHTML = `
            <span class="glass-icon-chip" aria-hidden="true">
                <svg class="ui-icon" viewBox="0 0 24 24">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
                    <polyline points="14 2 14 8 20 8"/>
                </svg>
            </span>
            <span class="selected-file-name" title="${escapeHtml(file.webkitRelativePath || file.name)}">
                ${escapeHtml(file.webkitRelativePath || file.name)}
            </span>
            <button type="button" class="remove-file" title="Remove file">×</button>
        `;

        item.querySelector(".remove-file").addEventListener("click", () => removeSelectedFile(index));
        selectedFilesContainer.appendChild(item);
    });

    button.disabled = false;
}

function removeSelectedFile(index) {
    selectedFiles.splice(index, 1);
    updateUploadUI();
}

function setUploadButtonProgress(isUploading, overallPct = 0, completed = 0, total = 0) {
    const button = document.getElementById("uploadButton");
    const fill = document.getElementById("uploadBtnProgressFill");
    const content = document.getElementById("uploadBtnContent");
    if (!button || !fill || !content) return;

    if (isUploading) {
        button.classList.add("is-uploading");
        fill.style.width = `${Math.min(100, Math.max(0, overallPct)).toFixed(1)}%`;
        content.innerHTML = `
            <span class="btn-spinner" aria-hidden="true"></span>
            <span>Uploading ${completed}/${total} · ${overallPct.toFixed(0)}%</span>
        `;
    } else {
        button.classList.remove("is-uploading");
        fill.style.width = "0%";
        content.innerHTML = `
            <span class="glass-icon-chip" aria-hidden="true">
                <svg class="ui-icon" viewBox="0 0 24 24">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                    <polyline points="17 8 12 3 7 8"/>
                    <line x1="12" y1="3" x2="12" y2="15"/>
                </svg>
            </span>
            <span>Upload Files</span>
        `;
    }
}

async function uploadFiles(triggerEl = null) {
    if (selectedFiles.length === 0) return;

    const button = document.getElementById("uploadButton");
    const status = document.getElementById("uploadStatus");
    const header = document.getElementById("selectedFilesHeader");
    const uploader = getStoredUserName();

    const maxFileSize = 3 * 1024 * 1024 * 1024;
    const oversizedFile = selectedFiles.find(file => file.size > maxFileSize);

    if (oversizedFile) {
        status.className = "status error";
        status.textContent = `File "${oversizedFile.name}" exceeds the maximum allowed size of 3 GB.`;
        return;
    }

    if (!uploader) {
        openNameModal(false, () => uploadFiles(triggerEl), triggerEl);
        return;
    }

    if (header) header.style.display = "none";
    isUploading = true;
    button.disabled = true;
    button.style.transform = "";
    document.body.classList.add("is-busy");

    const filesToUpload = [...selectedFiles];
    const totalBatchBytes = filesToUpload.reduce((sum, f) => sum + (f.size || 0), 0) || 1;
    let uploadedBytesCompleted = 0;

    setUploadButtonProgress(true, 0, 0, filesToUpload.length);

    const selectedFilesContainer = document.getElementById("selectedFiles");
    selectedFilesContainer.innerHTML = "";

    const rows = filesToUpload.map(file => {
        const item = document.createElement("div");
        item.className = "upload-item";
        item.innerHTML = `
            <div class="upload-item-header">
                <span class="glass-icon-chip" aria-hidden="true">
                    <svg class="ui-icon" viewBox="0 0 24 24">
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
                        <polyline points="14 2 14 8 20 8"/>
                    </svg>
                </span>
                <span class="upload-item-name" title="${escapeHtml(file.webkitRelativePath || file.name)}">
                    ${escapeHtml(file.webkitRelativePath || file.name)}
                </span>
                <span class="upload-percent">0%</span>
            </div>
            <div class="upload-progress">
                <div class="upload-progress-bar"></div>
            </div>
            <div class="upload-progress-info">
                <span class="upload-speed">Waiting...</span>
                <span class="upload-eta">Waiting...</span>
            </div>
        `;
        selectedFilesContainer.appendChild(item);

        return {
            item,
            bar: item.querySelector(".upload-progress-bar"),
            percent: item.querySelector(".upload-percent"),
            speed: item.querySelector(".upload-speed"),
            eta: item.querySelector(".upload-eta")
        };
    });

    const formatSpeed = bytesPerSecond => `${formatSize(bytesPerSecond)}/s`;

    const formatEta = seconds => {
        if (!Number.isFinite(seconds) || seconds < 0) return "Calculating...";
        seconds = Math.ceil(seconds);
        const hours = Math.floor(seconds / 3600);
        const minutes = Math.floor((seconds % 3600) / 60);
        const secs = seconds % 60;
        if (hours > 0) return `${hours}h ${minutes}m ${secs}s remaining`;
        if (minutes > 0) return `${minutes}m ${secs}s remaining`;
        return `${secs}s remaining`;
    };

    const uploadOneFile = (file, row, completedCount) => {
        return new Promise((resolve, reject) => {
            const xhr = new XMLHttpRequest();
            const formData = new FormData();

            formData.append("uploader", uploader);
            formData.append("files", file, file.name);
            formData.append("relativePath", file.webkitRelativePath || file.name);

            const startTime = performance.now();
            let lastLoaded = 0;
            let lastTime = startTime;

            xhr.upload.addEventListener("progress", event => {
                if (!event.lengthComputable) return;

                const now = performance.now();
                const loaded = event.loaded;
                const total = event.total || file.size;
                const percent = Math.min(100, (loaded / total) * 100);

                row.bar.style.width = `${percent.toFixed(1)}%`;
                row.percent.textContent = `${percent.toFixed(0)}%`;

                const overallPct = Math.min(100, ((uploadedBytesCompleted + loaded) / totalBatchBytes) * 100);
                setUploadButtonProgress(true, overallPct, completedCount, filesToUpload.length);

                const elapsedSeconds = (now - startTime) / 1000;
                const intervalSeconds = (now - lastTime) / 1000;

                let speed;
                if (intervalSeconds >= 0.25) {
                    speed = (loaded - lastLoaded) / intervalSeconds;
                    lastLoaded = loaded;
                    lastTime = now;
                } else if (elapsedSeconds > 0) {
                    speed = loaded / elapsedSeconds;
                } else {
                    speed = 0;
                }

                row.speed.textContent = speed > 0 ? formatSpeed(speed) : "Starting...";
                const remaining = total - loaded;
                row.eta.textContent = speed > 0 ? formatEta(remaining / speed) : "Calculating...";
            });

            xhr.addEventListener("load", () => {
                let result = null;
                try {
                    result = xhr.responseText ? JSON.parse(xhr.responseText) : null;
                } catch {
                    // IIS may return an HTML error page instead of JSON.
                }

                if (xhr.status >= 200 && xhr.status < 300) {
                    row.item.classList.add("success");
                    row.bar.style.width = "100%";
                    row.percent.textContent = "100%";
                    row.speed.textContent = "Complete";
                    row.eta.textContent = "Done";
                    resolve(result);
                    return;
                }

                reject(new Error(result?.message || `Upload failed for "${file.name}" (HTTP ${xhr.status}).`));
            });

            xhr.addEventListener("error", () => {
                reject(new Error(`Network error while uploading "${file.name}".`));
            });

            xhr.addEventListener("abort", () => {
                reject(new Error(`Upload cancelled for "${file.name}".`));
            });

            xhr.open("POST", "/api/upload");
            xhr.send(formData);
        });
    };

    let completed = 0;
    const failedFiles = [];

    status.className = "status success";
    status.textContent = `Uploading 0 of ${filesToUpload.length}...`;

    for (let i = 0; i < filesToUpload.length; i++) {
        const file = filesToUpload[i];
        const row = rows[i];

        row.speed.textContent = "Uploading...";
        row.eta.textContent = "Calculating...";

        try {
            await uploadOneFile(file, row, completed);
            completed++;
            uploadedBytesCompleted += file.size || 0;
            const overallPct = Math.min(100, (uploadedBytesCompleted / totalBatchBytes) * 100);
            setUploadButtonProgress(true, overallPct, completed, filesToUpload.length);
            status.textContent = `Uploading ${completed} of ${filesToUpload.length}...`;
        } catch (error) {
            row.item.classList.add("error");
            row.speed.textContent = "Failed";
            row.eta.textContent = error.message;
            failedFiles.push(file);
            uploadedBytesCompleted += file.size || 0;
            status.className = "status error";
            status.textContent = `Completed ${completed} of ${filesToUpload.length}; continuing...`;
        }
    }

    setUploadButtonProgress(false);

    if (failedFiles.length === 0) {
        status.className = "status success";
        status.textContent = filesToUpload.length === 1
            ? "Upload completed successfully."
            : `${completed} files uploaded successfully.`;

        selectedFiles = [];
        updateUploadUI();

        if (currentPath.toLowerCase() === "uploads") {
            loadFiles(currentPath);
        }
    } else {
        status.className = "status error";
        status.textContent = `${completed} of ${filesToUpload.length} files uploaded. Failed: ${failedFiles.map(f => f.name).join(", ")}`;
        selectedFiles = failedFiles;
        updateUploadUI();
    }

    isUploading = false;
    button.disabled = selectedFiles.length === 0;
    document.body.classList.remove("is-busy");
}
