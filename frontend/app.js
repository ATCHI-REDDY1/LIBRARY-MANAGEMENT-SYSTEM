const { useState, useEffect, useRef } = React;
const html = htm.bind(React.createElement);
const API = window.location.port === "5500" ? "http://localhost:3000/api" : "/api";
const TOKEN_KEY = "lms_token";
const AUTH_ROLL_KEY = "lms_auth_roll";
const getAuthToken = () => {
  const savedToken = localStorage.getItem(TOKEN_KEY);
  if (savedToken) return savedToken;
  const sessionToken = sessionStorage.getItem(TOKEN_KEY);
  if (sessionToken) {
    localStorage.setItem(TOKEN_KEY, sessionToken);
    sessionStorage.removeItem(TOKEN_KEY);
  }
  return sessionToken;
};
const clearAuthToken = () => {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(AUTH_ROLL_KEY);
  sessionStorage.removeItem(TOKEN_KEY);
};
const getAuthRoll = () => {
  const savedRoll = localStorage.getItem(AUTH_ROLL_KEY);
  if (savedRoll) return savedRoll;
  const token = getAuthToken();
  if (!token) return null;
  try {
    const encodedPayload = token.split(".")[0].replace(/-/g, "+").replace(/_/g, "/");
    const paddedPayload = encodedPayload.padEnd(Math.ceil(encodedPayload.length / 4) * 4, "=");
    return JSON.parse(atob(paddedPayload)).roll || null;
  } catch {
    return null;
  }
};
const request = async (path, options) => {
  let r;
  const token = getAuthToken();
  try {
    r = await fetch(API + path, {
      ...options,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
    });
  } catch {
    throw new Error("Cannot reach the server. Check that the backend is running.");
  }
  let data = null;
  try {
    data = await r.json();
  } catch {
    // empty or non-JSON body
  }
  if (!r.ok) {
    // An expired or invalid login: go back to the login page.
    if (r.status === 401 && !path.startsWith("/auth/")) {
      clearAuthToken();
      window.location.reload();
    }
    throw Object.assign(new Error((data && data.error) || "Request failed (" + r.status + ")"), { status: r.status });
  }
  return data;
};
const pdfRequest = async (path, options) => {
  let response;
  const token = getAuthToken();
  try {
    response = await fetch(API + path, {
      ...options,
      headers: { ...(options.headers || {}), ...(token ? { Authorization: "Bearer " + token } : {}) },
    });
  } catch {
    throw new Error("Cannot reach the server. Check that the backend is running.");
  }
  if (!response.ok) {
    let data = null;
    try {
      data = await response.json();
    } catch {
      // The server may return a non-JSON error body.
    }
    if (response.status === 401) {
      clearAuthToken();
      window.location.reload();
    }
    throw new Error((data && data.error) || "PDF request failed (" + response.status + ").");
  }
  return response;
};
const uploadBookPdf = async (bookId, file) => {
  const response = await pdfRequest("/books/" + encodeURIComponent(bookId) + "/pdf", {
    method: "POST",
    headers: { "Content-Type": "application/pdf" },
    body: file,
  });
  return response.json();
};
const downloadBookPdf = async (book) => {
  const response = await pdfRequest("/books/" + encodeURIComponent(book.id) + "/pdf");
  const blobUrl = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = blobUrl;
  link.download = (String(book.title || "book").replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").slice(0, 100) || "book") + ".pdf";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
};
const PDFJS_MODULE_SRC =
  "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/build/pdf.min.mjs";
const PDFJS_WORKER_SRC =
  "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/build/pdf.worker.min.mjs";
const bookFieldName = (value) => {
  const field = String(value || "")
    .toLowerCase()
    .replace(/[^a-z]+/g, " ")
    .trim();
  if (/^(book )?title$/.test(field)) return "title";
  if (/^(book )?author$/.test(field)) return "author";
  if (/^(book )?category$/.test(field) || field === "genre") return "category";
  return null;
};
const cleanBookField = (value) =>
  String(value || "")
    .replace(/^[\s|;,]+|[\s|;,]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
const parsePdfBookLines = (rows) => {
  const records = [];
  let labelRecord = {};
  let pendingField = null;
  let delimitedColumns = null;
  let tableColumns = null;
  const addRecord = (record) => {
    const book = {
      title: cleanBookField(record.title),
      author: cleanBookField(record.author),
      cat: cleanBookField(record.category),
    };
    if (book.title && book.author && book.cat) {
      if (record.ordinal && record.pageNumber) {
        records.push({ ...book, ordinal: record.ordinal, pageNumber: record.pageNumber });
      } else {
        records.push(book);
      }
    }
  };
  const finishLabelRecord = () => {
    addRecord(labelRecord);
    labelRecord = {};
    pendingField = null;
  };
  const delimiterFor = (text) => {
    if (text.includes("|")) return /\s*\|\s*/;
    if (text.includes("\t")) return /\t+/;
    if ((text.match(/;/g) || []).length >= 2) return /\s*;\s*/;
    return null;
  };
  for (const row of rows) {
    const rawText = row.items.map((item) => item.str).join(" ").trim();
    if (!rawText) continue;
    const text = rawText.replace(/\s+/g, " ");
    const headerPositions = {};
    for (const item of row.items) {
      const field = bookFieldName(item.str);
      if (field && headerPositions[field] == null) headerPositions[field] = item.x;
    }
    if (["title", "author", "category"].every((field) => headerPositions[field] != null)) {
      if (Object.keys(labelRecord).length) finishLabelRecord();
      tableColumns = headerPositions;
      continue;
    }
    const numberedTitle = text.match(/^\s*(\d{1,4})[.)]\s+(.+?)\s*$/);
    if (numberedTitle) {
      if (Object.keys(labelRecord).length) finishLabelRecord();
      labelRecord.title = cleanBookField(numberedTitle[2]);
      labelRecord.ordinal = Number(numberedTitle[1]);
      labelRecord.pageNumber = row.pageNumber;
      pendingField = "title";
      continue;
    }
    const delimiter = delimiterFor(rawText);
    const cells = delimiter ? rawText.split(delimiter).map(cleanBookField) : null;
    if (cells && cells.length >= 3) {
      if (Object.keys(labelRecord).length) finishLabelRecord();
      const header = cells.map(bookFieldName);
      if (["title", "author", "category"].every((field) => header.includes(field))) {
        delimitedColumns = Object.fromEntries(header.map((field, index) => [field, index]).filter(([field]) => field));
        continue;
      }
      const columns = delimitedColumns || { title: 0, author: 1, category: 2 };
      addRecord({
        title: cells[columns.title],
        author: cells[columns.author],
        category: cells[columns.category],
      });
      continue;
    }
    const labels = [...text.matchAll(/\b(title|author|category|genre)\s*:\s*/gi)];
    if (labels.length) {
      labels.forEach((match, index) => {
        const field = bookFieldName(match[1]);
        if (field === "title" && Object.keys(labelRecord).length) finishLabelRecord();
        const start = match.index + match[0].length;
        const end = index + 1 < labels.length ? labels[index + 1].index : text.length;
        const value = cleanBookField(text.slice(start, end));
        if (value) {
          labelRecord[field] = value;
          pendingField = null;
        } else {
          pendingField = field;
        }
      });
      continue;
    }
    if (pendingField) {
      const value = cleanBookField(text);
      if (value) {
        if (pendingField === "title" && labelRecord.title) {
          labelRecord.title += " " + value;
        } else {
          labelRecord[pendingField] = value;
          if (pendingField !== "title") pendingField = null;
        }
      }
      continue;
    }
    if (tableColumns) {
      if (Object.keys(labelRecord).length) finishLabelRecord();
      const orderedColumns = Object.entries(tableColumns).sort((a, b) => a[1] - b[1]);
      const cellsByField = { title: [], author: [], category: [] };
      for (const item of row.items) {
        if (!item.str.trim()) continue;
        let column = 0;
        for (let index = 0; index < orderedColumns.length - 1; index++) {
          const boundary = (orderedColumns[index][1] + orderedColumns[index + 1][1]) / 2;
          if (item.x >= boundary) column = index + 1;
        }
        cellsByField[orderedColumns[column][0]].push(item.str);
      }
      addRecord({
        title: cellsByField.title.join(" "),
        author: cellsByField.author.join(" "),
        category: cellsByField.category.join(" "),
      });
    }
  }
  finishLabelRecord();
  return records;
};
const attachPdfBookCovers = async (pdf, records) => {
  const recordsByPage = new Map();
  for (const record of records) {
    if (!record.ordinal || !record.pageNumber) continue;
    if (!recordsByPage.has(record.pageNumber)) recordsByPage.set(record.pageNumber, []);
    recordsByPage.get(record.pageNumber).push(record);
  }
  for (const [pageNumber, pageRecords] of recordsByPage) {
    const page = await pdf.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1.5 });
    const pageCanvas = document.createElement("canvas");
    pageCanvas.width = Math.ceil(viewport.width);
    pageCanvas.height = Math.ceil(viewport.height);
    const pageContext = pageCanvas.getContext("2d");
    if (!pageContext) throw new Error("Could not prepare PDF cover extraction.");
    await page.render({ canvasContext: pageContext, viewport }).promise;
    for (const record of pageRecords) {
      const slot = (record.ordinal - 1) % 8;
      const column = slot % 4;
      const gridRow = Math.floor(slot / 4);
      const sourceX = Math.round(viewport.width * (0.095 + column * 0.215));
      const sourceY = Math.round(viewport.height * (0.175 + gridRow * 0.275));
      const sourceWidth = Math.round(viewport.width * 0.17);
      const sourceHeight = Math.round(viewport.height * 0.12);
      const coverCanvas = document.createElement("canvas");
      coverCanvas.width = sourceWidth;
      coverCanvas.height = sourceHeight;
      const coverContext = coverCanvas.getContext("2d");
      if (!coverContext) throw new Error("Could not prepare a book cover image.");
      coverContext.drawImage(
        pageCanvas,
        sourceX,
        sourceY,
        sourceWidth,
        sourceHeight,
        0,
        0,
        sourceWidth,
        sourceHeight,
      );
      record.cover = coverCanvas.toDataURL("image/jpeg", 0.88);
      coverCanvas.width = 0;
      coverCanvas.height = 0;
    }
    pageCanvas.width = 0;
    pageCanvas.height = 0;
  }
};
const readBooksFromPdf = async (file) => {
  const pdfjs = await import(PDFJS_MODULE_SRC);
  pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_SRC;
  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  const pdf = await loadingTask.promise;
  try {
    const rows = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      let row = null;
      const items = content.items
        .filter((item) => typeof item.str === "string" && item.str.trim())
        .map((item) => ({
          str: item.str,
          x: item.transform[4],
          y: item.transform[5],
          hasEOL: item.hasEOL,
        }));
      for (const item of items) {
        if (!row || Math.abs(row.y - item.y) > 3) {
          row = { y: item.y, items: [] };
          row.pageNumber = pageNumber;
          rows.push(row);
        }
        row.items.push(item);
        if (item.hasEOL) row = null;
      }
    }
    if (!rows.length) {
      throw new Error("This PDF contains no selectable text. Scanned PDFs need OCR before import.");
    }
    const records = parsePdfBookLines(rows);
    if (!records.length) {
      throw new Error(
        "No book records found. Use a table with Title, Author, Category headings, pipe-separated rows, or labeled fields.",
      );
    }
    const isCatalogGrid = rows.some((row) =>
      row.items.some((item) => item.str.toLowerCase().includes("book catalog")),
    );
    if (isCatalogGrid && records.every((record) => record.ordinal && record.pageNumber)) {
      await attachPdfBookCovers(pdf, records);
    }
    return records;
  } finally {
    await loadingTask.destroy();
  }
};
const extractPdfCover = async (file) => {
  const pdfjs = await import(PDFJS_MODULE_SRC);
  pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_SRC;
  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  const pdf = await loadingTask.promise;
  let pageCanvas;
  try {
    if (!pdf.numPages) throw new Error("The selected PDF has no pages.");
    const page = await pdf.getPage(1);
    const baseViewport = page.getViewport({ scale: 1 });
    const scale = Math.min(1.5, 1400 / Math.max(baseViewport.width, baseViewport.height));
    const viewport = page.getViewport({ scale });
    pageCanvas = document.createElement("canvas");
    pageCanvas.width = Math.ceil(viewport.width);
    pageCanvas.height = Math.ceil(viewport.height);
    const pageContext = pageCanvas.getContext("2d");
    if (!pageContext) throw new Error("Could not prepare the PDF cover page.");
    await page.render({ canvasContext: pageContext, viewport }).promise;
    return await squareCoverFromImage(pageCanvas);
  } finally {
    if (pageCanvas) {
      pageCanvas.width = 0;
      pageCanvas.height = 0;
    }
    await loadingTask.destroy();
  }
};
const DEFAULT_PREF = { lang: "en", theme: "dark" };
// The server stores preferences as {} on a fresh database; without merging in the
// defaults, T[pref.lang] is undefined and the app crashes right after login.
const normPref = (p) => {
  const m = { ...DEFAULT_PREF, ...(p || {}) };
  if (!T[m.lang]) m.lang = DEFAULT_PREF.lang;
  m.theme = "dark";
  return m;
};

const T = {
  en: {
    home: "Home",
    features: "Features",
    about: "About",
    dash: "Dashboard",
    my: "My Profile",
    edit: "Edit Profile",
    settings: "Settings",
    lang: "Language",
    logout: "Log out",
    save: "Save Changes",
    login: "Login",
    signup: "Sign Up",
    h1: "Find it.",
    h2: "Book it.",
    h3: "Read it.",
    sub: "Search the catalog, book your copy in seconds and track your due dates. No queues, no paperwork.",
    welcome: "Welcome back",
  },
};
const SEED = []; // catalog starts empty; the administrator adds books
const FEATS = [
  [
    "🔍",
    "Smart Book Search",
    "Find books instantly using title, author, ISBN or category.",
  ],
  [
    "📚",
    "Manage Your Books",
    "Track borrowed books, due dates, renewals and history.",
  ],
  [
    "🕘",
    "Easy Reservations",
    "Reserve unavailable books and monitor your queue position.",
  ],
  [
    "💻",
    "Digital Library",
    "Access digital books, PDFs and online learning resources.",
  ],
  [
    "🔔",
    "Smart Notifications",
    "Receive reminders about due dates, reservations and fines.",
  ],
  [
    "📊",
    "Library Analytics",
    "Administrators can monitor books, students and library activity.",
  ],
];

const AFEATS = [
  [
    "📊",
    "Dashboard",
    "View live counts of books, issued items and registered students.",
    "dash",
  ],
  [
    "📚",
    "Manage Books",
    "Add new books to the catalog and remove old ones.",
    "books",
  ],
  ["📤", "Issue Book", "Student responses are recorded here.", "issue"],
  [
    "📥",
    "Return Book",
    "Mark issued books as returned and make them available again.",
    "return",
  ],
  [
    "💳",
    "Manage Fines & Payments",
    "Record fines for students and track the payments received.",
    "fines",
  ],
  [
    "📜",
    "History",
    "See everything done in the student and administrator logins.",
    "history",
  ],
];

const today = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 6e4)
    .toISOString()
    .slice(0, 10);
};
const fd = (s) => (s ? s.split("-").reverse().join("-") : "-");
const cp = (b) => (b.copies == null ? 1 : b.copies); // copies available now
const tot = (b, bk) =>
  b.total != null
    ? b.total
    : cp(b) +
      (bk || [])
        .filter((x) => x.bookId === b.id)
        .reduce((s, x) => s + (x.copies || 1), 0); // all copies the library owns

// One copy handed back to the library (never above the number of copies it owns).
const giveBack = (b) => (b.total != null ? Math.min(cp(b) + 1, b.total) : cp(b) + 1);

function Avatar({ u, cls }) {
  return u && u.pic
    ? html`<img class=${"av " + (cls || "")} src=${u.pic} alt="profile" />`
    : html`<span class=${"av " + (cls || "")}
        >${u && u.name ? u.name[0].toUpperCase() : "?"}</span
      >`;
}

function BookCover({ src, title }) {
  if (!src)
    return html`<div class="book-cover book-cover-empty" role="img" aria-label=${title + " cover not uploaded"}>
        <span>No cover</span>
      </div>`;
  return html`<img class="book-cover" src=${src} alt=${title + " cover"} />`;
}

async function squareCoverFromImage(image) {
  const imageWidth = image.naturalWidth || image.width;
  const imageHeight = image.naturalHeight || image.height;
  if (!imageWidth || !imageHeight) throw new Error("The selected cover image is empty or invalid.");
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1024;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Your browser could not process the cover image.");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  const scale = Math.min(canvas.width / imageWidth, canvas.height / imageHeight);
  const width = imageWidth * scale;
  const height = imageHeight * scale;
  context.drawImage(image, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);

  const pngCover = canvas.toDataURL("image/png");
  if (pngCover.length <= 250_000) return pngCover;
  for (const quality of [0.9, 0.84, 0.78, 0.7, 0.62, 0.55]) {
    const compressed = canvas.toDataURL("image/jpeg", quality);
    if (compressed.length <= 250_000) return compressed;
  }
  throw new Error("Could not resize the cover small enough. Choose a smaller image.");
}
async function squareCoverFromFile(file) {
  if (!file.type.startsWith("image/")) throw new Error("Choose an image file for the book cover.");
  if (file.size > 10 * 1024 * 1024) throw new Error("Book cover image must be smaller than 10 MB.");

  const imageData = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read the selected cover image."));
    reader.onload = () => {
      if (typeof reader.result !== "string") reject(new Error("Could not read the selected cover image."));
      else resolve(reader.result);
    };
    reader.readAsDataURL(file);
  });
  const image = await new Promise((resolve, reject) => {
    const loadedImage = new Image();
    loadedImage.onerror = () => reject(new Error("Could not open the selected cover image."));
    loadedImage.onload = () => resolve(loadedImage);
    loadedImage.src = imageData;
  });
  return squareCoverFromImage(image);
}

const YEARS = ["1st Year", "2nd Year", "3rd Year", "4th Year"];
const ADMIN_ID = /^LIB\d{3,5}$/;
const EMAIL_ID = /^\S+@\S+\.\S+$/;
function Auth({ onLogin }) {
  const [mode, setMode] = useState("login"),
    [f, setF] = useState({}),
    [err, setErr] = useState(""),
    [ok, setOk] = useState(""),
    [codeLen, setCodeLen] = useState(4),
    [showPassword, setShowPassword] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const signup = mode === "signup";
  const forgot = mode === "forgot";
  const reset = mode === "reset";
  const id = (f.id || "").trim();
  const isAdminId = ADMIN_ID.test(id.toUpperCase());
  const swap = (m) => (e) => {
    e.preventDefault();
    setMode(m);
    setShowPassword(false);
    setErr("");
    setOk("");
    setF({ id: f.id || "" });
  };
  const submit = async () => {
    setErr("");
    setOk("");
    if (forgot) {
      if (!id) return setErr("Enter your username or email.");
      try {
        const result = await request("/auth/forgot", {
          method: "POST",
          body: JSON.stringify({ identifier: id }),
        });
        setF({ id });
        setCodeLen(result.codeLength || 4);
        setMode("reset");
        return setOk(result.message || "If this account has an email address on file, a code has been sent to it.");
      } catch (e) {
        return setErr(e.message);
      }
    }
    if (reset) {
      if (!id) return setErr("Enter your username or email.");
      if (!new RegExp("^\\d{" + codeLen + "}$").test((f.code || "").trim()))
        return setErr("Enter the " + codeLen + "-digit code from your email.");
      if (!f.pw || f.pw.length < 6) return setErr("Password must be at least 6 characters.");
      if (f.pw !== f.pw2) return setErr("Passwords do not match.");
      try {
        await request("/auth/reset", {
          method: "POST",
          body: JSON.stringify({ identifier: id, code: f.code.trim(), newPassword: f.pw }),
        });
        setF({ id });
        setMode("login");
        return setOk("Password changed! Please login with your new password.");
      } catch (e) {
        return setErr(e.message);
      }
    }
    if (!id || !f.pw) return setErr("Enter your user number and password.");
    if (!signup) {
      try {
        const result = await request("/auth/login", {
          method: "POST",
          body: JSON.stringify({ identifier: id, password: f.pw }),
        });
        localStorage.setItem(TOKEN_KEY, result.token);
        localStorage.setItem(AUTH_ROLL_KEY, result.user.roll);
        sessionStorage.removeItem(TOKEN_KEY);
        return await onLogin(result.user);
      } catch (e) {
        return setErr(e.message);
      }
    }
    const up = id.toUpperCase();
    if (up.startsWith("LIB") && !ADMIN_ID.test(up))
      return setErr("Administrator numbers are LIB followed by 3 to 5 digits, e.g. LIB001.");
    if (!isAdminId && !EMAIL_ID.test(id) && !/^[A-Za-z0-9._-]{3,30}$/.test(id))
      return setErr("Enter your college mail ID or roll number.");
    if (f.pw.length < 6) return setErr("Password must be at least 6 characters.");
    if (f.pw !== f.pw2) return setErr("Passwords do not match.");
    if (isAdminId && !f.code) return setErr("Enter the administrator code.");
    const roll = isAdminId ? up : EMAIL_ID.test(id) ? id.toLowerCase() : up;
    const role = isAdminId ? "admin" : "student";
    const name = EMAIL_ID.test(id)
      ? id.split("@")[0].replace(/[._-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
      : roll;
    try {
      await request("/auth/signup", {
        method: "POST",
        body: JSON.stringify({ name, roll, email: EMAIL_ID.test(id) ? id.toLowerCase() : "", role, password: f.pw, adminCode: f.code || "" }),
      });
      setF({ id });
      setMode("login");
      setOk("Account created! Please login.");
    } catch (e) {
      setErr(e.message);
    }
  };
  const title = signup ? "Create your account" : forgot ? "Forgot your password?" : reset ? "Reset your password" : "Welcome back";
  const subtitle = signup
    ? "Sign up with your user number."
    : forgot
      ? "Enter your username or email and we will email you a verification code."
      : reset
        ? "Enter the code from your email and choose a new password."
        : "Login with your user number and password.";
  const button = signup ? "Create Account" : forgot ? "Send Reset Code" : reset ? "Reset Password" : "Login";
  return html`<div class="auth">
    <div class="box" onKeyDown=${(e) => e.key === "Enter" && submit()}>
      <div class="brand">
        <div class="logo">📚</div>
        Library Management System
      </div>
      <h2 style=${{ margin: "18px 0 2px" }}>${title}</h2>
      <p class="mut" style=${{ fontSize: 13, margin: 0 }}>${subtitle}</p>
      <label>${forgot || reset ? "Username / Email" : "User Number"}</label>
      <input
        value=${f.id || ""}
        onInput=${set("id")}
        placeholder=${forgot || reset ? "Enter your username or email" : ""}
        autocomplete="username"
      />
      ${reset &&
      html`<div>
        <label>Reset Code</label
        ><input value=${f.code || ""} onInput=${set("code")} inputmode="numeric" maxlength=${codeLen} placeholder=${"Enter the " + codeLen + "-digit code"} autocomplete="one-time-code" />
      </div>`}
      ${!forgot &&
      html`<div>
        <label>${signup ? "Create Password" : reset ? "New Password" : "Password"}</label
        ><div class="password-input-wrap">
          <input
            type=${mode === "login" && showPassword ? "text" : "password"}
            value=${f.pw || ""}
            onInput=${set("pw")}
            autocomplete=${signup || reset ? "new-password" : "current-password"}
          />
          ${mode === "login" &&
          html`<button
            class="password-toggle"
            type="button"
            aria-label=${showPassword ? "Hide password" : "Show password"}
            aria-pressed=${showPassword}
            onClick=${() => setShowPassword(!showPassword)}
            onKeyDown=${(e) => e.stopPropagation()}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              ${showPassword
                ? html`<path d="M3 3l18 18M10.6 10.6a2 2 0 002.8 2.8" />
                    <path d="M9.9 5.2A10.7 10.7 0 0112 5c5 0 8.5 4.5 9.5 7-.4 1-1.2 2.2-2.3 3.2M6.2 6.2C3.9 7.7 2.8 9.8 2.5 12c.5 1.3 2 3.5 4.5 5a10.5 10.5 0 005 1.2c.8 0 1.5-.1 2.2-.3" />`
                : html`<path d="M2.5 12S6 5 12 5s9.5 7 9.5 7-3.5 7-9.5 7-9.5-7-9.5-7z" />
                    <circle cx="12" cy="12" r="3" />`}
            </svg>
          </button>`}
        </div>
      </div>`}
      ${(signup || reset) &&
      html`<div>
        <label>${reset ? "Confirm New Password" : "Confirm Password"}</label
        ><input type="password" value=${f.pw2 || ""} onInput=${set("pw2")} autocomplete="new-password" />
      </div>`}
      ${signup &&
      isAdminId &&
      html`<div>
        <label>Administrator Code</label
        ><input type="password" value=${f.code || ""} onInput=${set("code")} autocomplete="off" />
      </div>`}
      ${mode === "login" &&
      html`<p class="swap" style=${{ textAlign: "right", margin: "8px 0 0" }}>
        <a href="#" onClick=${swap("forgot")}>Forgot password?</a>
      </p>`}
      ${err && html`<div class="err">${err}</div>`}${ok && html`<div class="ok">${ok}</div>`}
      <button class="btn" style=${{ width: "100%", marginTop: 18 }} onClick=${submit}>
        ${button}
      </button>
      ${forgot || reset
        ? html`<p class="swap">
            ${reset && html`<a href="#" onClick=${swap("forgot")}>Resend code</a> · `}
            <a href="#" onClick=${swap("login")}>Back to login</a>
          </p>`
        : html`<p class="swap">
            ${signup ? "Already have an account? " : "Don't have an account? "}
            <a href="#" onClick=${swap(signup ? "login" : "signup")}>${signup ? "Login" : "Sign up"}</a>
          </p>`}
    </div>
  </div>`;
}

// Shown right after a student logs in while Email, Year or Department is still empty.
// Saving goes through the normal state save, so the data reaches the backend and
// then appears in My Profile.
function ProfileSetup({ user, users, onSave, onLogout }) {
  const [em, setEm] = useState(user.email || ""),
    [yr, setYr] = useState(user.year || ""),
    [dp, setDp] = useState(user.dept || ""),
    [sc, setSc] = useState(user.section || ""),
    [err, setErr] = useState("");
  const save = () => {
    const email = em.trim().toLowerCase();
    if (!email) return setErr("Enter your college email.");
    if (!EMAIL_ID.test(email)) return setErr("Enter a valid email address.");
    if (users.some((u) => u.roll !== user.roll && (u.email || "").toLowerCase() === email))
      return setErr("This email is already used by another account.");
    if (!yr) return setErr("Select your year.");
    if (!dp.trim()) return setErr("Enter your department.");
    onSave({ email, year: yr, dept: dp.trim(), section: sc.trim() });
  };
  return html`<div class="ov">
    <div class="modal" onKeyDown=${(e) => e.key === "Enter" && save()}>
      <div class="mh"><b>Complete your profile</b></div>
      <p class="mut" style=${{ fontSize: 13, margin: "0 0 4px" }}>
        Hi ${user.name}, please add your details to continue.
      </p>
      <label>College Email</label>
      <input
        type="email"
        placeholder="you@college.edu"
        value=${em}
        onInput=${(e) => setEm(e.target.value)}
      />
      <label>Year</label>
      <select value=${yr} onChange=${(e) => setYr(e.target.value)}>
        <option value="">Select year</option>
        ${YEARS.map((y) => html`<option key=${y} value=${y}>${y}</option>`)}
      </select>
      <label>Department</label>
      <input
        placeholder="e.g. Computer Science"
        maxlength="150"
        value=${dp}
        onInput=${(e) => setDp(e.target.value)}
      />
      <label>Section (optional)</label>
      <input placeholder="e.g. A" maxlength="30" value=${sc} onInput=${(e) => setSc(e.target.value)} />
      ${err && html`<div class="err">${err}</div>`}
      <div class="foot" style=${{ gap: 10 }}>
        <button class="btn red" onClick=${onLogout}>Logout</button>
        <button class="btn" onClick=${save}>Save</button>
      </div>
    </div>
  </div>`;
}

function ProfileModal({ user, users, pref, update, onClose, onLogout }) {
  const t = T[pref.lang];
  const [tab, setTab] = useState("edit"),
    [pic, setPic] = useState(user.pic),
    [em, setEm] = useState(user.email || ""),
    [yr, setYr] = useState(user.year || ""),
    [dp, setDp] = useState(user.dept || ""),
    [sc, setSc] = useState(user.section || ""),
    [p0, setP0] = useState(""),
    [p1, setP1] = useState(""),
    [p2, setP2] = useState(""),
    [msg, setMsg] = useState(""),
    [bad, setBad] = useState(false);
  const pick = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const r = new FileReader();
    r.onload = () => {
      const im = new Image();
      im.onload = () => {
        const c = document.createElement("canvas");
        c.width = c.height = 160;
        const x = c.getContext("2d");
        const s = Math.min(im.width, im.height);
        x.drawImage(
          im,
          (im.width - s) / 2,
          (im.height - s) / 2,
          s,
          s,
          0,
          0,
          160,
          160,
        );
        setPic(c.toDataURL("image/jpeg", 0.8));
      };
      im.src = r.result;
    };
    r.readAsDataURL(file);
  };
  const save = async () => {
    setMsg("");
    setBad(true);
    const student = user.role !== "admin";
    const email = em.trim().toLowerCase();
    if (student) {
      if (email && !EMAIL_ID.test(email)) return setMsg("Enter a valid email address.");
      if (email && users.some((u) => u.roll !== user.roll && (u.email || "").toLowerCase() === email))
        return setMsg("This email is already used by another account.");
    }
    if (p1 || p2) {
      if (p1.length < 6)
        return setMsg("New password must be at least 6 characters.");
      if (p1 !== p2) return setMsg("Passwords do not match.");
      if (!p0) return setMsg("Enter your current password to change it.");
      try {
        // The password is changed on the server only; it never sits in the app state.
        await request("/auth/password", {
          method: "POST",
          body: JSON.stringify({ roll: user.roll, currentPassword: p0, newPassword: p1 }),
        });
      } catch (e) {
        return setMsg(e.message);
      }
    }
    update(
      student ? { pic, email, year: yr, dept: dp.trim(), section: sc.trim() } : { pic },
      !!p1,
    );
    setP0("");
    setP1("");
    setP2("");
    setBad(false);
    setMsg("Changes saved successfully.");
  };
  return html`<div class="ov" onClick=${onClose}>
    <div class="modal" onClick=${(e) => e.stopPropagation()}>
      <div class="mh">
        <b>${t.my}</b><button class="x" onClick=${onClose}>×</button>
      </div>
      <div class="tabs">
        <button
          class=${tab === "edit" ? "on" : ""}
          onClick=${() => setTab("edit")}
        >
          ${t.edit}</button
        ><button
          class=${tab === "set" ? "on" : ""}
          onClick=${() => setTab("set")}
        >
          ${t.settings}
        </button>
      </div>
      ${tab === "edit"
        ? html`<div
            style=${{ display: "flex", flexDirection: "column", flex: 1 }}
          >
            <div style=${{ display: "flex", gap: 14, alignItems: "center" }}>
              <${Avatar} u=${{ ...user, pic }} cls="big" />
              <div>
                <b>${user.name}</b>
                <div class="mut" style=${{ fontSize: 12 }}>
                  ${user.role === "admin"
                    ? "Administrator"
                    : [
                        user.roll,
                        user.email && user.email !== user.roll ? user.email : "",
                        user.year,
                        user.dept,
                        user.section && "Section " + user.section,
                        "Student",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                </div>
              </div>
            </div>
            <label>Change Profile Picture</label
            ><input type="file" accept="image/*" onChange=${pick} />
            ${user.role !== "admin" &&
            html`<div>
              <label>College Email</label>
              <input
                type="email"
                placeholder="you@college.edu"
                value=${em}
                onInput=${(e) => setEm(e.target.value)}
              />
              <label>Year</label>
              <select value=${yr} onChange=${(e) => setYr(e.target.value)}>
                <option value="">Select year</option>
                ${YEARS.map((y) => html`<option key=${y} value=${y}>${y}</option>`)}
              </select>
              <label>Department</label>
              <input
                placeholder="e.g. Computer Science"
                maxlength="150"
                value=${dp}
                onInput=${(e) => setDp(e.target.value)}
              />
              <label>Section</label>
              <input
                placeholder="e.g. A"
                maxlength="30"
                value=${sc}
                onInput=${(e) => setSc(e.target.value)}
              />
            </div>`}
            <label>Current Password</label
          ><input
            type="password"
            placeholder="Only needed to change your password"
            value=${p0}
            onInput=${(e) => setP0(e.target.value)}
            autocomplete="current-password"
          />
          <label>Change Password</label
            ><input
              type="password"
              placeholder="New password"
              value=${p1}
              onInput=${(e) => setP1(e.target.value)}
            />
            <input
              style=${{ marginTop: 8 }}
              type="password"
              placeholder="Confirm new password"
              value=${p2}
              onInput=${(e) => setP2(e.target.value)}
            />
            ${msg && html`<div class=${bad ? "err" : "ok"}>${msg}</div>`}
            <div class="foot">
              <button class="btn" onClick=${save}>${t.save}</button>
            </div>
          </div>`
        : html`<div>
            <button
              class="btn red"
              style=${{ marginTop: 18, width: "100%" }}
              onClick=${onLogout}
            >
              ${t.logout}
            </button>
          </div>`}
    </div>
  </div>`;
}

const QUOTES = [
  ["A reader lives a thousand lives before he dies.", "George R.R. Martin"],
  ["Small steps every day beat big plans someday.", "Study tip"],
  ["Read 20 pages a day and finish 20+ books a year.", "Study tip"],
  ["The more that you read, the more things you will know.", "Dr. Seuss"],
];
const QUICK_S = [["🔍", "Find a book", 0], ["📚", "My books", 1], ["🕘", "Reserve", 2], ["💻", "Digital library", 3]];
const QUICK_A = [["📊", "Dashboard", "dash"], ["📚", "Books", "books"], ["📤", "Issue", "issue"], ["📥", "Return", "return"], ["📚", "AOB", "aob"], ["📜", "History", "history"]];
const GOAL = 30;
const dkey = (d) =>
  new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);

function Hub({ t, user, admin, onExplore, storage, setStorage }) {
  const gk = "lms_goal_" + user.roll;
  const goal = storage[gk] || {};
  const [qi, setQi] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setQi((i) => (i + 1) % QUOTES.length), 6000);
    return () => clearInterval(id);
  }, []);
  const add = (n) => {
    const g = { ...goal, [today()]: Math.max(0, (goal[today()] || 0) + n) };
    setStorage({ ...storage, [gk]: g });
  };
  const days = [...Array(7)].map((_, i) => {
    const d = new Date();
    d.setDate(d.getDate() - (6 - i));
    return { d, k: dkey(d), m: goal[dkey(d)] || 0 };
  });
  const mins = goal[today()] || 0;
  let streak = 0;
  for (let i = 6; i >= 0; i--) {
    if (days[i].m > 0) streak++;
    else if (i !== 6) break;
  }
  const pct = Math.min(1, mins / GOAL);
  const C = 2 * Math.PI * 42;
  const q = QUOTES[qi];
  return html`<div class="portal hub">
    <div class="hub-top">
      <div>
        <b class="hub-hi">${t.welcome}, ${user.name.split(" ")[0]} 👋</b>
        <div class="mut" style=${{ fontSize: 12 }}>
          ${new Date().toLocaleDateString(undefined, {
            weekday: "long",
            day: "numeric",
            month: "long",
          })}
        </div>
      </div>
      ${!admin &&
      html`<div class="streak" title="Days in a row you read">
        🔥 <b>${streak}</b> day${streak === 1 ? "" : "s"}
      </div>`}
    </div>
    ${!admin &&
    html`<div class="goal">
      <div class="ring">
        <svg viewBox="0 0 100 100">
          <circle class="ring-bg" cx="50" cy="50" r="42" />
          <circle
            class="ring-fg"
            cx="50"
            cy="50"
            r="42"
            strokeDasharray=${C}
            strokeDashoffset=${C * (1 - pct)}
          />
        </svg>
        <div class="ring-n"><b>${mins}</b><small>/ ${GOAL} min</small></div>
      </div>
      <div class="goal-r">
        <b>${pct >= 1 ? "Goal reached! 🎉" : "Today's reading goal"}</b>
        <div class="mut" style=${{ fontSize: 12 }}>
          ${pct >= 1 ? "Great work, keep the streak alive." : GOAL - mins + " min to go"}
        </div>
        <div class="week">
          ${days.map(
            (x, i) =>
              html`<span
                key=${x.k}
                class=${"dot" + (x.m > 0 ? " on" : "") + (i === 6 ? " now" : "")}
                title=${x.k + ": " + x.m + " min"}
                >${x.d.toLocaleDateString(undefined, { weekday: "narrow" })}</span
              >`,
          )}
        </div>
        <div class="row" style=${{ marginTop: 10, gap: 6 }}>
          <button class="chip" onClick=${() => add(10)}>+10 min</button>
          <button class="chip" onClick=${() => add(30)}>+30 min</button>
          ${mins > 0 &&
          html`<button class="chip ghost" onClick=${() => add(-mins)}>Reset</button>`}
        </div>
      </div>
    </div>`}
    <div class="quote" key=${qi}>
      <span>“${q[0]}”</span><small>${q[1]}</small>
    </div>
    <div class="quick">
      ${(admin ? QUICK_A : QUICK_S).map(
        (a) =>
          html`<button class="qa" key=${a[1]} onClick=${() => onExplore(a[2])}>
            <span>${a[0]}</span>${a[1]}
          </button>`,
      )}
    </div>
  </div>`;
}

function Home({ t, user, onExplore, storage, setStorage }) {
  const admin = user.role === "admin";
  return html`<div>
    <div class="hero" id="home">
      <div>
        <div class="tag">■ SMART DIGITAL LIBRARY</div>
        <h1>${t.h1}<br /><span>${t.h2}</span><br />${t.h3}</h1>
        <p class="mut" style=${{ maxWidth: 460 }}>${t.sub}</p>
        <div class="stats">
          <div><b>24/7</b><small>Digital Access</small></div>
          <div><b>10K+</b><small>Books</small></div>
          <div><b>100%</b><small>Digital</small></div>
        </div>
      </div>
      <${Hub} t=${t} user=${user} admin=${admin} onExplore=${onExplore} storage=${storage} setStorage=${setStorage} />
    </div>
  </div>`;
}

function Dashboard({ user, users, books, setBooks, log, onBack }) {
  const [ti, setTi] = useState(""),
    [au, setAu] = useState("");
  const isAdmin = user.role === "admin";
  const act = (id, by) => {
    const bk = books.find((b) => b.id === id);
    if (!bk || (by && (bk.by || cp(bk) < 1))) return;
    setBooks(
      books.map((b) =>
        b.id === id ? { ...b, by, copies: by ? cp(b) - 1 : giveBack(b) } : b,
      ),
    );
    log(
      "student",
      user.name,
      (by ? "Borrowed" : "Returned") + ' "' + (bk ? bk.title : "") + '"',
      { roll: user.roll, email: user.email, book: bk ? bk.title : "" },
    );
  };
  const add = () => {
    if (!ti || !au) return;
    setBooks([...books, { id: Date.now(), title: ti, author: au, by: null }]);
    setTi("");
    setAu("");
  };
  return html`<div class="wrap">
    <${Back} onBack=${onBack} />
    <h2>${isAdmin ? "Administrator Dashboard" : "Student Dashboard"}</h2>
    ${isAdmin &&
    html`<div class="card" style=${{ marginBottom: 16 }}>
      <b>Add a book</b>
      <div class="row" style=${{ marginTop: 10 }}>
        <input
          placeholder="Title"
          value=${ti}
          onInput=${(e) => setTi(e.target.value)}
        /><input
          placeholder="Author"
          value=${au}
          onInput=${(e) => setAu(e.target.value)}
        /><button class="btn" onClick=${add}>Add</button>
      </div>
    </div>`}
    <div class="card tw">
      <table>
        <thead>
          <tr>
            <th>Title</th>
            <th>Author</th>
            <th>Status</th>
            ${!isAdmin && html`<th></th>`}${isAdmin && html`<th></th>`}
          </tr>
        </thead>
        <tbody>
          ${books.map(
            (b) =>
              html`<tr key=${b.id}>
                <td>
                  <div class="book-title-cell">
                    <${BookCover} src=${b.cover} title=${b.title} />
                    <span>${b.title}</span>
                  </div>
                </td>
                <td>${b.author}</td>
                <td>
                  ${b.by
                    ? b.by === user.roll
                      ? "Borrowed by you"
                      : isAdmin
                        ? "Borrowed (" + b.by + ")"
                        : "Borrowed"
                    : cp(b) > 0
                      ? "Available"
                      : "Not available"}
                </td>
                <td>
                  ${isAdmin
                    ? html`<button
                        class="btn alt"
                        onClick=${() =>
                          setBooks(books.filter((x) => x.id !== b.id))}
                      >
                        Remove
                      </button>`
                    : !b.by
                      ? html`<button
                          class="btn"
                          disabled=${cp(b) < 1}
                          onClick=${() => act(b.id, user.roll)}
                        >
                          Borrow
                        </button>`
                      : b.by === user.roll
                        ? html`<button
                            class="btn alt"
                            onClick=${() => act(b.id, null)}
                          >
                            Return
                          </button>`
                        : html`<span class="mut">Reserved queue</span>`}
                </td>
              </tr>`,
          )}
        </tbody>
      </table>
    </div>
    ${isAdmin &&
    html`<div class="card tw" style=${{ marginTop: 16 }}>
      <b>Registered students</b>
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Roll No</th>
            <th>Email</th>
          </tr>
        </thead>
        <tbody>
          ${users
            .filter((u) => u.role === "student")
            .map(
              (u) =>
                html`<tr key=${u.roll}>
                  <td>${u.name}</td>
                  <td>${u.roll}</td>
                  <td>${u.email}</td>
                </tr>`,
            )}
        </tbody>
      </table>
    </div>`}
  </div>`;
}
// Adds days to a YYYY-MM-DD date and returns YYYY-MM-DD (no timezone shift)
const addDays = (s, n) => {
  if (!s) return "";
  const [y, m, d] = s.split("-").map(Number);
  const x = new Date(y, m - 1, d + n);
  return (
    x.getFullYear() +
    "-" +
    String(x.getMonth() + 1).padStart(2, "0") +
    "-" +
    String(x.getDate()).padStart(2, "0")
  );
};

function NeedModal({ book, user, sent, mode, onClose, onOk }) {
  const t0 = today();
  const [st, setSt] = useState(t0),
    [en, setEn] = useState(book.endDate || addDays(t0, 15)),
    [acc, setAcc] = useState(false),
    [err, setErr] = useState(""),
    [n, setN] = useState("1"),
    [note, setNote] = useState("");
  const endDate = book.endDate || addDays(st, 15);
  const late =
    en && endDate && en > endDate
      ? Math.round((new Date(en) - new Date(endDate)) / 864e5)
      : 0;
  const ok = () => {
    // Name, roll, email, year and department always come from the student's profile.
    const ex = {
      name: user.name,
      roll: user.roll,
      email: user.email || "",
      note: note.trim(),
    };
    if (mode === "issue") {
      const missing = [!user.email && "Email", !user.year && "Year", !user.dept && "Department"].filter(Boolean);
      if (missing.length)
        return setErr(
          "Please complete your profile first (" + missing.join(", ") + "): open My Profile, then Edit Profile.",
        );
      return onOk(book, t0, "", false, 1, ex);
    }
    if (!st || !en)
      return setErr("Please select the start date and return date.");
    if (st < t0) return setErr("Start date cannot be in the past.");
    if (en < st) return setErr("Return date cannot be before the start date.");
    const k = Math.floor(Number(n));
    if (!(k >= 1)) return setErr("Enter the number of copies needed.");
    if (k > cp(book))
      return setErr(
        "Only " +
          cp(book) +
          " " +
          (cp(book) === 1 ? "copy is" : "copies are") +
          " available.",
      );
    onOk(book, st, en, acc, k, ex);
  };
  if (sent)
    return html`<div class="ov">
      <div class="modal" style=${{ textAlign: "center", alignItems: "center" }}>
        <div style=${{ fontSize: 46, color: "#16a34a" }}>✔</div>
        <h3 style=${{ margin: "8px 0 4px" }}>
          ${mode === "issue" ? "Issue request submitted" : "Booking confirmed"}
        </h3>
        <div class="mut" style=${{ fontSize: 13 }}>${book.title}</div>
        <div class="mut" style=${{ fontSize: 12, marginTop: 8 }}>
          Returning to the search page…
        </div>
      </div>
    </div>`;
  return html`<div class="ov student-need-overlay" onClick=${onClose}>
    <div class="modal student-need-modal" onClick=${(e) => e.stopPropagation()}>
      <div class="mh">
        <b>${mode === "issue" ? "Issue about this book" : "Need this book"}</b
        ><button class="x" onClick=${onClose}>×</button>
      </div>
      <h3 style=${{ margin: "10px 0 2px" }}>${book.title}</h3>
      <${BookCover} src=${book.cover} title=${book.title} />
      <div class="mut" style=${{ fontSize: 13 }}>
        ${book.author}${book.cat ? " · " + book.cat : ""}
      </div>
      <div class="row" style=${{ margin: "14px 0 0" }}>
        ${[
          ["Copies available", cp(book)],
          ["End date", fd(endDate)],
          ["Fine per day", "₹" + (book.fine || 0)],
        ]
          .filter((x, i) => mode === "need" || i === 0)
          .map(
            (x) =>
              html`<div
                class="card"
                key=${x[0]}
                style=${{ flex: 1, padding: 10, minWidth: 90 }}
              >
                <p>${x[0]}</p>
                <b>${x[1]}</b>
              </div>`,
          )}
      </div>
      ${mode === "issue" &&
      html`<div>
        <div class="mut" style=${{ fontSize: 12, marginTop: 10 }}>
          These details are taken from your profile.
        </div>
        ${[
          ["Student Name", user.name],
          ["Roll Number", user.roll],
          ["College Email", user.email],
          ["Year", user.year],
          ["Department", user.dept],
          ["Section", user.section],
        ].map(
          (x) =>
            html`<div key=${x[0]}>
              <label>${x[0]}</label>
              <input value=${x[1] || ""} placeholder="Not set - update your profile" disabled />
            </div>`,
        )}
      </div>`}
      ${mode === "need" &&
      html`<div>
        <label>No. of Copies Needed</label
        ><input
          type="number"
          min="1"
          max=${mode === "need" ? cp(book) : undefined}
          value=${n}
          onInput=${(e) => setN(e.target.value)}
        />
        <label>Start Date</label
        ><input
          type="date"
          min=${t0}
          max=${book.endDate || undefined}
          value=${st}
          onInput=${(e) => {
            const nextStart = e.target.value;
            setSt(nextStart);
            if (!book.endDate) setEn(addDays(nextStart, 15));
          }}
        />
        <label>Return Date</label
        ><input
          type="date"
          min=${st}
          value=${en}
          onInput=${(e) => setEn(e.target.value)}
        />
      </div>`}
      ${mode === "issue" &&
      html`<div>
        <label>Reason / Note (optional)</label
        ><input
          value=${note}
          onInput=${(e) => setNote(e.target.value)}
          placeholder="Why do you need this book?"
        />
      </div>`}
      ${mode === "need" &&
      html`<div>
        ${late > 0 &&
        html`<div class="err">
          Returning ${late} day(s) after the end date. Fine:
          ₹${late * (book.fine || 0)}
        </div>`}
        <label class="chk"
          ><input
            type="checkbox"
            checked=${acc}
            onChange=${(e) => setAcc(e.target.checked)}
          />I accept the fine of ₹${book.fine || 0} per day${" "}
          ${endDate
            ? "if I return after " + fd(endDate)
            : "if I return late"}</label
        >
      </div>`}
      ${err && html`<div class="err">${err}</div>`}
      <div class="foot" style=${{ gap: 8 }}>
        <button class="btn alt" onClick=${onClose}>Cancel</button
        ><button class="btn" onClick=${ok}>
          ${mode === "issue" ? "Submit" : "OK"}
        </button>
      </div>
    </div>
  </div>`;
}


function Back({ onBack }) {
  return html`<button
    class="btn back"
    onClick=${() => {
      onBack();
      window.scrollTo(0, 0);
    }}
  >
    ← Back
  </button>`;
}

function Feature({
  i,
  user,
  users,
  books,
  setBooks,
  fines,
  bookings,
  setBookings,
  issues,
  setIssues,
  storage,
  setStorage,
  onRefreshState,
  log,
  onBack,
}) {
  const f = FEATS[i];
  const [q, setQ] = useState(""),
    [bookFilter, setBookFilter] = useState(""),
    [rs, setRs] = useState([]),
    [need, setNeed] = useState(null),
    [done, setDone] = useState(""),
    [sent, setSent] = useState(false),
    [mode, setMode] = useState("need"),
    [paymentInfoOpen, setPaymentInfoOpen] = useState(false),
    [paymentFineIds, setPaymentFineIds] = useState([]),
    [pdfDownloads, setPdfDownloads] = useState({}),
    [digitalSearch, setDigitalSearch] = useState(""),
    [digitalFilter, setDigitalFilter] = useState(""),
    [showAob, setShowAob] = useState(false),
    [aobSearch, setAobSearch] = useState(""),
    [selectedCatalogBook, setSelectedCatalogBook] = useState(null),
    [aobEntries, setAobEntries] = useState(
      Array.isArray(storage.aobEntries) ? storage.aobEntries : [],
    ),
    [aobLoading, setAobLoading] = useState(false),
    [aobError, setAobError] = useState("");
  const [paymentRequest, setPaymentRequest] = useState(null);
  const [paymentActionLoading, setPaymentActionLoading] = useState(false);
  const [paymentError, setPaymentError] = useState("");
  const [transactionReference, setTransactionReference] = useState("");
  useEffect(() => {
    if (
      !paymentInfoOpen ||
      !paymentRequest ||
      paymentRequest.status !== "awaiting_verification"
    )
      return;
    let active = true;
    const refreshPaymentStatus = async () => {
      try {
        const state = await onRefreshState();
        if (!active) return;
        const latestRequest = (state.paymentRequests || []).find(
          (item) => item.id === paymentRequest.id,
        );
        if (latestRequest) setPaymentRequest(latestRequest);
        setPaymentError("");
      } catch (error) {
        if (active) setPaymentError("Could not refresh payment status: " + error.message);
      }
    };
    const interval = window.setInterval(refreshPaymentStatus, 8000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [paymentInfoOpen, paymentRequest && paymentRequest.id, paymentRequest && paymentRequest.status]);
  const mine = books.filter((b) => b.by === user.roll);
  const myFineRecords = fines.filter((fine) => fine.roll === user.roll);
  const paymentSettings =
    storage.paymentSettings && typeof storage.paymentSettings === "object"
      ? storage.paymentSettings
      : {};
  const pendingPaymentFines = fines.filter(
    (fine) => paymentFineIds.includes(String(fine.id)) && !fine.paid,
  );
  const paymentAmount =
    paymentRequest && Number(paymentRequest.amount) >= 0
      ? paymentRequest.amount
      : pendingPaymentFines.reduce((sum, fine) => sum + Number(fine.amount || 0), 0);
  const totalFineAmount = myFineRecords.reduce(
    (sum, fine) => sum + Number(fine.amount || 0),
    0,
  );
  const paidFineAmount = myFineRecords
    .filter((fine) => fine.paid)
    .reduce((sum, fine) => sum + Number(fine.amount || 0), 0);
  const aobQuery = aobSearch.trim().toLowerCase();
  const visibleAobEntries = aobEntries.filter((entry) =>
    [entry.bookName, entry.rackName, entry.currentAddress].some((value) =>
      String(value || "").toLowerCase().includes(aobQuery),
    ),
  );
  const openAob = async () => {
    setShowAob(true);
    setAobSearch("");
    setAobLoading(true);
    setAobError("");
    try {
      const state = await request("/state");
      setAobEntries(
        state.storage && Array.isArray(state.storage.aobEntries)
          ? state.storage.aobEntries
          : [],
      );
    } catch (error) {
      setAobError("Could not load AOB information: " + error.message);
    } finally {
      setAobLoading(false);
    }
  };
  const submitPaymentReference = async () => {
    if (!paymentRequest || paymentActionLoading) return;
    setPaymentError("");
    setPaymentActionLoading(true);
    try {
      const result = await request(
        "/payment-requests/" + encodeURIComponent(paymentRequest.id) + "/submit",
        {
          method: "POST",
          body: JSON.stringify({ transactionReference }),
        },
      );
      setPaymentRequest(result.paymentRequest);
    } catch (error) {
      setPaymentError(error.message);
    } finally {
      setPaymentActionLoading(false);
    }
  };
  const downloadPdf = async (book) => {
    setPdfDownloads((current) => ({ ...current, [book.id]: { status: "downloading" } }));
    try {
      await downloadBookPdf(book);
      setPdfDownloads((current) => ({ ...current, [book.id]: { status: "done" } }));
    } catch (error) {
      setPdfDownloads((current) => ({
        ...current,
        [book.id]: { status: "error", message: error.message },
      }));
    }
  };
  const confirmNeed = (b, start, due, acc, k, ex) => {
    const rec = {
      id: Date.now(),
      bookId: b.id,
      title: b.title,
      name: ex.name || user.name,
      roll: ex.roll || user.roll,
      email: ex.email || user.email,
      start,
      due,
      fineAccepted: acc,
      copies: k,
      note: ex.note,
    };
    if (mode === "issue") {
      setIssues([...issues, rec]);
      log(
        "student",
        rec.name,
        'Submitted an issue request for "' + b.title + '"',
        { roll: rec.roll, email: rec.email, book: b.title },
      );
      setDone('Issue request submitted for "' + b.title + '".');
    } else {
      setBookings([...bookings, rec]);
      log(
        "student",
        rec.name,
        "Booked " +
          k +
          " " +
          (k === 1 ? "copy" : "copies") +
          ' of "' +
          b.title +
          '" (start ' +
          fd(start) +
          ", due " +
          fd(due) +
          ", " +
          (acc ? "fine accepted" : "fine not accepted") +
          ")",
        {
          roll: rec.roll,
          email: rec.email,
          book: b.title,
          copies: k,
          start,
          due,
          fine: acc ? "Fine accepted" : "Fine not accepted",
        },
      );
      setBooks(
        books.map((x) => (x.id === b.id ? { ...x, copies: cp(x) - k } : x)),
      );
      setDone(
        'Booking confirmed for "' +
          b.title +
          '" (' +
          k +
          " " +
          (k === 1 ? "copy" : "copies") +
          ").",
      );
    }
    setSent(true);
    setTimeout(() => {
      setSent(false);
      setNeed(null);
      setQ("");
      setBookFilter("");
      window.scrollTo(0, 0);
    }, 1000); // back to the search page after 1 second
  };
  const ret = (id) => {
    const bk = books.find((b) => b.id === id);
    setBooks(
      books.map((b) =>
        b.id === id && b.by ? { ...b, by: null, copies: giveBack(b) } : b,
      ),
    );
    log("student", user.name, 'Returned "' + (bk ? bk.title : "") + '"', {
      roll: user.roll,
      email: user.email,
      book: bk ? bk.title : "",
    });
  };
  const requestBook = (book, requestMode) => {
    setDone("");
    setMode(requestMode);
    setNeed(book);
    setSelectedCatalogBook(null);
  };
  let body;
  if (i === 0) {
    const r = books.filter((b) =>
      (b.title + " " + b.author + " " + (b.cat || ""))
        .toLowerCase()
        .includes(bookFilter.toLowerCase()),
    );
    body = html`<div class="book-directory book-directory--admin">
      <div class="admin-book-directory-heading">
        <div>
          <span class="admin-book-eyebrow">LIBRARY CATALOG</span>
          <h3 class="student-directory-title">Find a Book</h3>
        </div>
        <span class="admin-book-count">${r.length} of ${books.length} ${books.length === 1 ? "book" : "books"}</span>
      </div>
      <div class="admin-book-search" role="search">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="10.8" cy="10.8" r="6.8"></circle>
          <path d="m16 16 5 5"></path>
        </svg>
        <input
          type="search"
          aria-label="Search books by title, author, or category"
          placeholder="Search for books, authors, or genres..."
          value=${q}
          onInput=${(e) => {
            setQ(e.target.value);
            setBookFilter(e.target.value.trim());
          }}
        />
        ${q &&
        html`<button
          type="button"
          class="admin-book-search-clear"
          aria-label="Clear book search"
          onClick=${() => {
            setQ("");
            setBookFilter("");
          }}
        >×</button>`}
      </div>
      ${r.length
        ? html`<div class="student-card-grid book-card-grid">
            ${r.map(
              (b) =>
                html`<article class="student-card book-card student-book-card admin-book-card" key=${b.id}>
                  <div
                    class="admin-book-open"
                    role="button"
                    tabindex="0"
                    aria-label=${"View details for " + b.title}
                    onClick=${() => setSelectedCatalogBook(b)}
                    onKeyDown=${(e) => {
                      if (e.currentTarget !== e.target) return;
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelectedCatalogBook(b);
                      }
                    }}
                  >
                    <${BookCover} src=${b.cover} title=${b.title} />
                    <div class="student-card-details">
                      <p class="book-card-title"><span>Title:</span> <strong>${b.title}</strong></p>
                      <p><span>Author:</span> <strong>${b.author}</strong></p>
                      <p><span>Category:</span> <strong>${b.cat || "-"}</strong></p>
                      <p><span>Availability:</span> <strong>${cp(b) > 0
                        ? cp(b) + " " + (cp(b) === 1 ? "copy" : "copies") + " available"
                        : "Not available"}</strong></p>
                    </div>
                    <span class="admin-book-view-hint">Open book details <span aria-hidden="true">↗</span></span>
                  </div>
                  ${cp(b) > 0
                    ? html`<button class="btn" onClick=${() => requestBook(b, "need")}>Need</button>`
                    : html`<button class="btn alt" onClick=${() => requestBook(b, "issue")}>Issue</button>`}
                </article>`,
            )}
          </div>`
        : html`<p class="admin-book-empty">${books.length
            ? "No books match your search."
            : "No books have been added yet."}</p>`}
    </div>`;
  } else if (i === 1) {
    const myB = bookings.filter((x) => x.roll === user.roll),
      myI = issues.filter((x) => x.roll === user.roll),
      myFines = myFineRecords;
    const bookRows = [
      ...myB.map((x) => ({ ...x, rowType: "booking", rowKey: "booking-" + x.id })),
      ...myI.map((x) => ({ ...x, rowType: "issue", rowKey: "issue-" + x.id })),
      ...mine.map((b) => {
        const requestRow = [...myB, ...myI].find(
          (x) => String(x.bookId) === String(b.id),
        );
        return {
          ...requestRow,
          bookId: b.id,
          title: b.title,
          start: requestRow ? requestRow.start : "",
          due: requestRow ? requestRow.due : "",
          rowType: "borrowed",
          rowKey: "borrowed-" + b.id,
          returnedBookId: b.id,
        };
      }),
    ];
    const finesFor = (row) =>
      myFines.filter(
        (fine) =>
          (fine.bookId != null && String(fine.bookId) === String(row.bookId)) ||
          ((fine.bookTitle || fine.title) &&
            String(fine.bookTitle || fine.title).toLowerCase() ===
              String(row.title || "").toLowerCase()),
      );
    const linkedFines = new Set(bookRows.flatMap((row) => finesFor(row)));
    const openPaymentDetails = async (fineItems) => {
      const unpaidFines = fineItems.filter((fine) => !fine.paid);
      if (!unpaidFines.length) return;
      setPaymentFineIds(unpaidFines.map((fine) => String(fine.id)));
      setPaymentRequest(null);
      setPaymentError("");
      setTransactionReference("");
      setPaymentInfoOpen(true);
      setPaymentActionLoading(true);
      try {
        const result = await request("/payment-requests", {
          method: "POST",
          body: JSON.stringify({ fineIds: unpaidFines.map((fine) => String(fine.id)) }),
        });
        setPaymentRequest(result.paymentRequest);
      } catch (error) {
        setPaymentError(error.message);
      } finally {
        setPaymentActionLoading(false);
      }
    };
    body =
      bookRows.length || myFines.length
        ? html`<div class="tw student-my-books-table">
            <table>
              <thead>
                <tr>
                  <th>Book Title</th>
                  <th>Start Date</th>
                  <th>Return Date</th>
                  <th>Status</th>
                  <th>Fine</th>
                  <th>Payment Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                ${bookRows.map((row) => {
                  const rowFines = finesFor(row);
                  const amount = rowFines.reduce(
                    (sum, fine) => sum + Number(fine.amount || 0),
                    0,
                  );
                  const paymentStatus = rowFines.length
                    ? rowFines.every((fine) => fine.paid)
                      ? "Paid"
                      : "Fine Pending"
                    : "No Fine";
                  const status =
                    row.rowType === "borrowed"
                      ? "Borrowed"
                      : row.rowType === "issue"
                        ? row.accepted
                          ? "Approved"
                          : "Waiting for approval"
                        : row.due && row.due < today()
                          ? "Overdue"
                          : "Booked";
                  return html`<tr key=${row.rowKey}>
                    <td>${row.title || "-"}</td>
                    <td>${row.start ? fd(row.start) : "-"}</td>
                    <td>${row.due ? fd(row.due) : "-"}</td>
                    <td>
                      <span class="student-my-books-status">${status}</span>
                      ${row.returnedBookId != null &&
                      html`<button
                        class="btn alt student-my-books-return"
                        onClick=${() => ret(row.returnedBookId)}
                      >Return</button>`}
                    </td>
                    <td>${rowFines.length ? "₹" + amount : "₹0"}</td>
                    <td>
                      <span class=${"student-payment-status " + (rowFines.length ? (paymentStatus === "Paid" ? "paid" : "pending") : "none")}>
                        ${paymentStatus}
                      </span>
                    </td>
                    <td>
                      <button
                        class="btn student-pay-fine"
                        disabled=${paymentStatus !== "Fine Pending"}
                        onClick=${() => openPaymentDetails(rowFines)}
                      >${rowFines.length && rowFines.every((fine) => fine.paid) ? "Paid" : "Pay Fine"}</button>
                    </td>
                  </tr>`;
                })}
                ${myFines.filter((fine) => !linkedFines.has(fine)).map(
                  (fine) =>
                    html`<tr key=${"fine-" + fine.id}>
                      <td title=${fine.reason || "Fine not linked to a book"}>-</td>
                      <td>-</td>
                      <td>-</td>
                      <td><span class="student-my-books-status">Fine recorded</span></td>
                      <td>₹${fine.amount || 0}</td>
                      <td>
                        <span class=${"student-payment-status " + (fine.paid ? "paid" : "pending")}>
                          ${fine.paid ? "Paid" : "Fine Pending"}
                        </span>
                      </td>
                      <td>
                        <button
                          class="btn student-pay-fine"
                          disabled=${fine.paid}
                          onClick=${() => openPaymentDetails([fine])}
                        >${fine.paid ? "Paid" : "Pay Fine"}</button>
                      </td>
                    </tr>`,
                )}
              </tbody>
            </table>
          </div>`
        : html`<p class="mut">
            You have not booked or borrowed any books yet. Search for a book and
            click Need to book it.
          </p>`;
  } else if (i === 2) {
    const un = books.filter((b) => b.by && b.by !== user.roll);
    body = un.length
      ? un.map(
          (b, k) =>
            html`<div class="li" key=${b.id}>
              <span>${b.title}</span>${rs.includes(b.id)
                ? html`<small>Queue position: ${rs.indexOf(b.id) + 1}</small>`
                : html`<button
                    class="btn alt"
                    onClick=${() => {
                      setRs([...rs, b.id]);
                      log("student", user.name, 'Reserved "' + b.title + '"', {
                        roll: user.roll,
                        email: user.email,
                        book: b.title,
                      });
                    }}
                  >
                    Reserve
                  </button>`}
            </div>`,
        )
      : html`<p class="mut">
          All books are currently available, so nothing needs to be reserved.
        </p>`;
  } else if (i === 3) {
    const digitalBooks = books.filter(
      (book) =>
        book.pdfId &&
        (book.title + " " + book.author + " " + (book.cat || ""))
          .toLowerCase()
          .includes(digitalFilter.toLowerCase()),
    );
    const hasDigitalBooks = books.some((book) => book.pdfId);
    body = html`<form
        class="book-search-form"
        onSubmit=${(e) => {
          e.preventDefault();
          setDigitalFilter(digitalSearch.trim());
        }}
      >
        <input
          type="search"
          aria-label="Search digital library by book title or author"
          placeholder="Search digital books"
          value=${digitalSearch}
          onInput=${(e) => setDigitalSearch(e.target.value)}
        />
        <button class="btn" type="submit">Find</button>
        <button
          class="btn book-search-reset"
          type="button"
          aria-label="Show all digital books and clear search"
          title="Show all digital books"
          onClick=${() => {
            setDigitalSearch("");
            setDigitalFilter("");
          }}
        >↻</button>
      </form>
      <div style=${{ marginTop: 12 }}>
        ${digitalBooks.length
      ? html`<div class="student-card-grid book-card-grid">
          ${digitalBooks.map(
            (book) =>
              html`<article class="student-card book-card student-book-card" key=${book.id}>
                <${BookCover} src=${book.cover} title=${book.title} />
                <div class="student-card-details">
                  <p class="book-card-title"><span>Title:</span> <strong>${book.title}</strong></p>
                  <p><span>Author:</span> <strong>${book.author}</strong></p>
                </div>
                <button
                  class="btn"
                  disabled=${pdfDownloads[book.id]?.status === "downloading"}
                  onClick=${() => downloadPdf(book)}
                >${pdfDownloads[book.id]?.status === "downloading" ? "Downloading…" : "Download PDF"}</button>
                ${pdfDownloads[book.id]?.status === "error" &&
                html`<small class="err">${pdfDownloads[book.id].message}</small>`}
              </article>`,
          )}
        </div>`
      : html`<p class="mut">${hasDigitalBooks ? "No digital books match your search." : "No downloadable books are available yet."}</p>`}
      </div>`;
  } else if (i === 4) {
    body = html`<div>
      ${fines
        .filter((x) => x.roll === user.roll && !x.paid)
        .map(
          (x) =>
            html`<div class="li" key=${x.id}>
              <span>Fine pending: ₹${x.amount} (${x.reason})</span>
            </div>`,
        )}${mine.map(
        (b) =>
          html`<div class="li" key=${b.id}>
            <span>Reminder: return "${b.title}" within 14 days</span>
          </div>`,
      )}
      <div class="li">
        <span>Welcome to the Library Management System</span>
      </div>
      <div class="li">
        <span>Late fines are applied after the due date</span>
      </div>
    </div>`;
  } else {
    const tc = books.reduce((s, b) => s + tot(b, bookings), 0),
      ac = books.reduce((s, b) => s + cp(b), 0);
    const myCopies = bookings
      .filter((x) => x.roll === user.roll)
      .reduce((s, x) => s + (x.copies || 1), 0);
    const st = [
      ["Total Books", tc],
      ["Borrowed", Math.max(0, tc - ac)],
      ["Borrowed by You", myCopies],
      ["Available", ac],
      ["Students", users.filter((u) => u.role === "student").length],
    ];
    body = html`<div class="grid" style=${{ marginTop: 0 }}>
      ${st.map(
        (s) =>
          html`<div class="card" key=${s[0]}>
            <p>${s[0]}</p>
            <h2 style=${{ margin: "6px 0 0" }}>${s[1]}</h2>
          </div>`,
      )}
    </div>`;
  }
  return html`<div class="wrap">
    <${Back} onBack=${onBack} />
    <div class="card">
      <div class="student-feature-heading">
        <div style=${{ display: "flex", alignItems: "center", gap: 10 }}>
          <div class="ic">${f[0]}</div>
          <h2 style=${{ margin: "10px 0 4px" }}>${f[1]}</h2>
        </div>
        ${i === 1 &&
        html`<div class="student-fine-summary">
          <div class="student-fine-summary-card">
            <span>Total Fine</span>
            <strong>₹${totalFineAmount.toLocaleString("en-IN")}</strong>
          </div>
          <div class="student-fine-summary-card">
            <span>Paid Amount</span>
            <strong>₹${paidFineAmount.toLocaleString("en-IN")}</strong>
          </div>
        </div>`}
        ${i === 0 &&
        html`<button class="btn" type="button" onClick=${openAob} disabled=${aobLoading}>
          ${aobLoading ? "Loading…" : "📚 AOB"}
        </button>`}
      </div>
      <div class="mut" style=${{ fontSize: 13, marginBottom: 14 }}>
        ${i === 0 ? "" : f[2]}
      </div>
      ${i === 0 &&
      done &&
      html`<div class="ok" style=${{ marginBottom: 10 }}>${done}</div>`}${body}
    </div>
    ${selectedCatalogBook &&
    ReactDOM.createPortal(
      html`<div class="ov admin-book-detail-overlay" onClick=${() => setSelectedCatalogBook(null)}>
        <section
          class="admin-book-detail-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="student-book-detail-title"
          onClick=${(e) => e.stopPropagation()}
          onKeyDown=${(e) => e.key === "Escape" && setSelectedCatalogBook(null)}
        >
          <div class="admin-book-detail-heading">
            <div>
              <span class="admin-book-eyebrow">CATALOG RECORD</span>
              <h2 id="student-book-detail-title">${selectedCatalogBook.title}</h2>
            </div>
            <button class="x admin-book-detail-close" aria-label="Close book details" onClick=${() => setSelectedCatalogBook(null)}>×</button>
          </div>
          <div class="admin-book-detail-content">
            <div class="admin-book-detail-cover">
              <${BookCover} src=${selectedCatalogBook.cover} title=${selectedCatalogBook.title} />
            </div>
            <div class="admin-book-detail-info">
              <p class="admin-book-detail-author">by ${selectedCatalogBook.author}</p>
              <p class="admin-book-detail-description">Book details and availability in the library catalog.</p>
              <div class="admin-book-detail-stats">
                <div><span>Category</span><strong>${selectedCatalogBook.cat || "Uncategorized"}</strong></div>
                <div><span>Copies available</span><strong>${cp(selectedCatalogBook)} / ${tot(selectedCatalogBook, bookings)}</strong></div>
                <div><span>Fine per day</span><strong>₹${selectedCatalogBook.fine || 0}</strong></div>
                <div><span>Status</span><strong>${cp(selectedCatalogBook) > 0 ? "Available" : "Currently unavailable"}</strong></div>
                <div><span>Digital edition</span><strong>${selectedCatalogBook.pdfId ? "Available" : "Not uploaded"}</strong></div>
              </div>
            </div>
          </div>
          <div class="admin-book-detail-footer">
            <span>BOOK ID · ${selectedCatalogBook.id}</span>
            <div class="student-book-detail-actions">
              <button class="btn alt" onClick=${() => setSelectedCatalogBook(null)}>Close</button>
              ${cp(selectedCatalogBook) > 0
                ? html`<button class="btn" onClick=${() => requestBook(selectedCatalogBook, "need")}>Need</button>`
                : html`<button class="btn" onClick=${() => requestBook(selectedCatalogBook, "issue")}>Issue</button>`}
            </div>
          </div>
        </section>
      </div>`,
      document.body,
    )}
    ${paymentInfoOpen &&
    html`<${Panel}
      title="Pay Fine"
      className="student-payment-modal"
      overlayClassName="student-payment-overlay"
      onClose=${() => setPaymentInfoOpen(false)}
    >
      <p class="student-payment-amount">Amount to pay: <strong>₹${paymentAmount}</strong></p>
      ${paymentActionLoading && !paymentRequest &&
      html`<p class="mut" role="status">Creating your secure payment request…</p>`}
      ${paymentRequest &&
      html`<p class="mut">Payment request: <strong>${paymentRequest.id}</strong></p>`}
      ${paymentSettings.qrCode &&
      html`<div class="student-payment-qr-wrap">
        <p>Scan this QR code to pay:</p>
        <img class="student-payment-qr" src=${paymentSettings.qrCode} alt="Administrator payment QR code" />
      </div>`}
      ${paymentSettings.mobileNumber &&
      html`<p class="student-payment-number">
        Mobile payment number: <strong>${paymentSettings.mobileNumber}</strong>
      </p>`}
      ${!paymentSettings.qrCode && !paymentSettings.mobileNumber
        ? html`<p class="err" role="alert">The administrator has not added payment details yet. Please contact the library administrator.</p>`
        : html`<p class="mut">Pay using the details above, then submit the transaction reference. Your fine remains pending until the administrator verifies the payment.</p>`}
      ${paymentRequest && paymentRequest.status === "awaiting_payment" &&
      html`<div class="student-payment-reference">
        <label for="student-payment-reference">Transaction Reference</label>
        <input
          id="student-payment-reference"
          type="text"
          maxLength="100"
          autoComplete="off"
          placeholder="Enter the reference shown by your payment app"
          value=${transactionReference}
          disabled=${paymentActionLoading}
          onInput=${(e) => setTransactionReference(e.target.value)}
        />
        <button
          class="btn"
          type="button"
          disabled=${paymentActionLoading || !transactionReference.trim()}
          onClick=${submitPaymentReference}
        >${paymentActionLoading ? "Submitting…" : "Submit for Verification"}</button>
      </div>`}
      ${paymentRequest && paymentRequest.status === "awaiting_verification" &&
      html`<p class="ok" role="status">
        Transaction reference submitted. Your fine will be marked paid only after administrator verification.
      </p>`}
      ${paymentRequest && paymentRequest.status === "confirmed" &&
      html`<p class="ok" role="status">Payment verified. This fine is paid.</p>`}
      ${paymentRequest && paymentRequest.status === "rejected" &&
      html`<p class="err" role="alert">
        Payment was not verified. ${paymentRequest.reviewNote || "Please contact the library administrator."}
      </p>`}
      ${paymentError && html`<p class="err" role="alert">${paymentError}</p>`}
      <div class="foot">
        <button class="btn alt" onClick=${() => setPaymentInfoOpen(false)}>Close</button>
      </div>
    </${Panel}>`}
    ${showAob &&
    ReactDOM.createPortal(
      html`<${Panel}
        title="AOB Information"
        className="student-aob-modal"
        overlayClassName="student-aob-overlay"
        onClose=${() => setShowAob(false)}
      >
        ${aobLoading
          ? html`<p class="mut">Loading AOB information…</p>`
          : aobError
            ? html`<div class="err" role="alert">${aobError}</div>`
            : aobEntries.length
              ? html`<div class="student-aob-content">
                  <div class="admin-book-directory-heading">
                    <span class="admin-book-eyebrow">LIBRARY DIRECTORY</span>
                    <span class="admin-book-count">${visibleAobEntries.length} of ${aobEntries.length} entries</span>
                  </div>
                  <div class="admin-book-search" role="search">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <circle cx="10.8" cy="10.8" r="6.8"></circle>
                      <path d="m16 16 5 5"></path>
                    </svg>
                    <input
                      type="search"
                      aria-label="Search AOB entries by book, rack, or address"
                      placeholder="Search by book, rack, or address..."
                      value=${aobSearch}
                      onInput=${(e) => setAobSearch(e.target.value)}
                    />
                    ${aobSearch &&
                    html`<button
                      type="button"
                      class="admin-book-search-clear"
                      aria-label="Clear AOB search"
                      onClick=${() => setAobSearch("")}
                    >×</button>`}
                  </div>
                  ${visibleAobEntries.length
                    ? html`<div class="student-card-grid aob-entry-grid">
                        ${visibleAobEntries.map(
                          (entry) =>
                            html`<article class="student-card aob-entry-card" key=${entry.id}>
                              <div class="student-card-details">
                                <p><span>Book Name:</span> <strong>${entry.bookName}</strong></p>
                                <p><span>Rack Name:</span> <strong>${entry.rackName}</strong></p>
                                <p><span>Current Address:</span> <strong>${entry.currentAddress}</strong></p>
                              </div>
                            </article>`,
                        )}
                      </div>`
                    : html`<p class="admin-book-empty">No AOB entries match your search.</p>`}
                </div>`
              : html`<p class="mut">No AOB information is available yet.</p>`}
      </${Panel}>`,
      document.body,
    )}
    ${need &&
    html`<${NeedModal}
      book=${need}
      onClose=${() => setNeed(null)}
      onOk=${confirmNeed}
      sent=${sent}
      mode=${mode}
      user=${user}
    />`}
  </div>`;
}

function AdminDash({
  page,
  user,
  users,
  books,
  setBooks,
  setUsers,
  fines,
  setFines,
  bookings,
  setBookings,
  issues,
  setIssues,
  log,
  history,
  paymentRequests,
  setPaymentRequests,
  setHistory,
  onBack,
  storage,
  setStorage,
  onStateVersion,
}) {
  const [ti, setTi] = useState(""),
    [au, setAu] = useState(""),
    [cat, setCat] = useState(""),
    [cover, setCover] = useState(""),
    [roll, setRoll] = useState(""),
    [bid, setBid] = useState(""),
    [msg, setMsg] = useState(""),
    [fr, setFr] = useState(""),
    [fa, setFa] = useState(""),
    [fw, setFw] = useState("");
  const [nc, setNc] = useState(""),
    [ed, setEd] = useState(""),
    [fn, setFn] = useState(""),
    [coverMessage, setCoverMessage] = useState(""),
    [coverError, setCoverError] = useState(false),
    [acc, setAcc] = useState(null),
    [addN, setAddN] = useState(""),
    [aerr, setAerr] = useState(""),
    [htab, setHtab] = useState(""),
    [addEnd, setAddEnd] = useState("");
  const [studentSearch, setStudentSearch] = useState(""),
    [studentFilter, setStudentFilter] = useState(""),
    [bookingSearch, setBookingSearch] = useState(""),
    [bookingFilter, setBookingFilter] = useState("");
  const savedPaymentSettings =
    storage.paymentSettings && typeof storage.paymentSettings === "object"
      ? storage.paymentSettings
      : {};
  const [paymentQrCode, setPaymentQrCode] = useState(savedPaymentSettings.qrCode || "");
  const [paymentMobileNumber, setPaymentMobileNumber] = useState(savedPaymentSettings.mobileNumber || "");
  const [paymentSettingsMessage, setPaymentSettingsMessage] = useState("");
  const [paymentSettingsError, setPaymentSettingsError] = useState(false);
  const [paymentReviewMessage, setPaymentReviewMessage] = useState("");
  const [paymentReviewError, setPaymentReviewError] = useState(false);
  const [reviewingPaymentRequest, setReviewingPaymentRequest] = useState("");
  const [catalogSearch, setCatalogSearch] = useState("");
  const [addingBook, setAddingBook] = useState(false);
  const [bookAdded, setBookAdded] = useState(false);
  const [importingBooks, setImportingBooks] = useState(false);
  const [bookImportMessage, setBookImportMessage] = useState("");
  const [bookImportError, setBookImportError] = useState(false);
  const bookAddedTimer = useRef(null);
  const bookImportInput = useRef(null);
  const paymentQrInput = useRef(null);
  const [savingBook, setSavingBook] = useState(false);
  const [selectedBookId, setSelectedBookId] = useState(null);
  const [bookCoverUploads, setBookCoverUploads] = useState({});
  const [bookPdfUploads, setBookPdfUploads] = useState({});
  const [editingBookId, setEditingBookId] = useState(null);
  const [editBookTitle, setEditBookTitle] = useState("");
  const [editBookAuthor, setEditBookAuthor] = useState("");
  const [editBookCategory, setEditBookCategory] = useState("");
  const [editBookAvailable, setEditBookAvailable] = useState("");
  const [editBookTotal, setEditBookTotal] = useState("");
  const [editBookFine, setEditBookFine] = useState("");
  const [editBookEndDate, setEditBookEndDate] = useState("");
  const [editBookMessage, setEditBookMessage] = useState("");
  useEffect(() => () => window.clearTimeout(bookAddedTimer.current), []);
  useEffect(() => {
    if (selectedBookId == null && editingBookId == null) return;
    const root = document.documentElement;
    const previousOverflow = root.style.overflow;
    root.style.overflow = "hidden";
    return () => {
      root.style.overflow = previousOverflow;
    };
  }, [selectedBookId, editingBookId]);
  const students = users.filter((u) => u.role === "student");
  const visibleStudents = students.filter((student) =>
    String(student.roll || "").toLowerCase().includes(studentFilter.toLowerCase()),
  );
  const visibleBookings = bookings.filter((booking) =>
    String(booking.roll || "").toLowerCase().includes(bookingFilter.toLowerCase()),
  );
  const catalogQuery = catalogSearch.trim().toLowerCase();
  const visibleCatalogBooks = books.filter((book) =>
    [book.title, book.author, book.cat].some((value) =>
      String(value || "").toLowerCase().includes(catalogQuery),
    ),
  );
  const aobEntries = Array.isArray(storage.aobEntries) ? storage.aobEntries : [];
  // Rolls can be college e-mail addresses (stored lowercase) or upper-case numbers.
  const userOf = (r) =>
    users.find((u) => String(u.roll).toLowerCase() === String(r || "").toLowerCase());
  const profileOf = (r) => userOf(r) || {};
  const findStudent = (v) =>
    students.find((s) => s.roll.toLowerCase() === String(v).trim().toLowerCase());
  const issued = books.filter((b) => b.by);
  const free = books.filter((b) => !b.by);
  const totalCopies = books.reduce((s, b) => s + tot(b, bookings), 0),
    availCopies = books.reduce((s, b) => s + cp(b), 0),
    outCopies = Math.max(0, totalCopies - availCopies);
  const accBook = acc ? books.find((b) => b.id === acc.bookId) : null;
  const selectedBook = books.find((b) => b.id === selectedBookId);
  const editingBook = books.find((b) => b.id === editingBookId);
  const openBookEditor = (book) => {
    setEditingBookId(book.id);
    setEditBookTitle(book.title || "");
    setEditBookAuthor(book.author || "");
    setEditBookCategory(book.cat || "");
    setEditBookAvailable(String(cp(book)));
    setEditBookTotal(String(tot(book, bookings)));
    setEditBookFine(String(book.fine ?? 0));
    setEditBookEndDate(book.endDate || "");
    setEditBookMessage("");
  };
  const closeBookEditor = () => {
    if (savingBook) return;
    setEditingBookId(null);
    setEditBookMessage("");
  };
  const saveBookEdits = async () => {
    if (savingBook) return;
    const title = editBookTitle.trim();
    const author = editBookAuthor.trim();
    const available = Number(editBookAvailable);
    const total = Number(editBookTotal);
    const fine = Number(editBookFine);
    if (!title || !author) {
      setEditBookMessage("Title and author are required.");
      return;
    }
    if (!Number.isFinite(fine) || fine < 0) {
      setEditBookMessage("Fine per day cannot be negative.");
      return;
    }
    if (!editBookAvailable.trim() || !Number.isInteger(available) || available < 0) {
      setEditBookMessage("Available copies must be a whole number of zero or more.");
      return;
    }
    if (!Number.isInteger(total) || total < 1) {
      setEditBookMessage("Total copies must be a whole number of at least one.");
      return;
    }
    const currentBook = books.find((book) => book.id === editingBookId);
    if (!currentBook) {
      setEditBookMessage("This book is no longer in the catalog.");
      return;
    }
    const unavailable = Math.max(0, tot(currentBook, bookings) - cp(currentBook));
    if (available + unavailable > total) {
      setEditBookMessage(
        `Total copies must be at least ${available + unavailable} to include available and currently borrowed/reserved copies.`,
      );
      return;
    }
    setSavingBook(true);
    try {
      await new Promise((resolve) => window.setTimeout(resolve, 1200));
      setBooks((current) =>
        current.map((book) =>
          book.id === editingBookId
            ? {
                ...book,
                title,
                author,
                cat: editBookCategory.trim(),
                copies: available,
                total,
                fine,
                endDate: editBookEndDate,
              }
            : book,
        ),
      );
      log("admin", user.name, 'Updated book "' + title + '"', {
        book: title,
        author,
        cat: editBookCategory.trim(),
        available,
        total,
        fine,
        endDate: editBookEndDate,
      });
      closeBookEditor();
    } finally {
      setSavingBook(false);
    }
  };
  const submitAccept = () => {
    const k = Math.floor(Number(addN));
    if (!accBook) return setAerr("This book no longer exists in the catalog.");
    if (!(k >= 1)) return setAerr("Enter how many copies should be added.");
    if (!addEnd) return setAerr("Select the end date for this book.");
    setBooks(
      books.map((b) =>
        b.id === accBook.id
          ? {
              ...b,
              copies: cp(b) + k,
              total: tot(b, bookings) + k,
              endDate: addEnd,
            }
          : b,
      ),
    );
    setIssues(
      issues.map((x) =>
        x.id === acc.id ? { ...x, accepted: true, added: k } : x,
      ),
    );
    log(
      "admin",
      user.name,
      "Accepted the issue request of " +
        acc.name +
        " (" +
        acc.roll +
        ') for "' +
        accBook.title +
        '" and added ' +
        k +
        " " +
        (k === 1 ? "copy" : "copies"),
      { book: accBook.title, copies: k, endDate: addEnd },
    );
    setAcc(null);
    setAddN("");
    setAddEnd("");
    setAerr("");
    setMsg(
      k +
        " " +
        (k === 1 ? "copy" : "copies") +
        ' added to "' +
        accBook.title +
        '". End date: ' +
        fd(addEnd),
    );
  };
  const nameOf = (r) => {
    const u = users.find((x) => x.roll === r);
    return u ? u.name : r;
  };
  const titles = {
    dash: "Dashboard",
    books: "Manage Books",
    aob: "AOB",
    issue: "Issue Book",
    return: "Return Book",
    fines: "Manage Fines & Payments",
    history: "History",
    settings: "Payment Settings",
  };
  const selectCover = (e) => {
    const input = e.currentTarget;
    const file = input.files && input.files[0];
    if (!file) return;
    setCover("");
    input.value = "";
    setCoverError(false);
    setCoverMessage("");
    squareCoverFromFile(file).then(
      (squareCover) => {
        setCover(squareCover);
        setCoverError(false);
        setCoverMessage("Cover image ready.");
      },
      (error) => {
        setCoverError(true);
        setCoverMessage(error.message);
      },
    );
  };
  const loadPaymentQrFile = (file) => {
    if (!file || paymentQrCode) return;
    setPaymentSettingsMessage("");
    setPaymentSettingsError(false);
    if (!file.type.startsWith("image/")) {
      setPaymentSettingsError(true);
      setPaymentSettingsMessage("Choose an image file for the payment QR code.");
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setPaymentSettingsError(true);
      setPaymentSettingsMessage("Payment QR image must be smaller than 2 MB.");
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => {
      setPaymentSettingsError(true);
      setPaymentSettingsMessage("Could not read the selected QR image.");
    };
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        setPaymentSettingsError(true);
        setPaymentSettingsMessage("Could not read the selected QR image.");
        return;
      }
      setPaymentQrCode(reader.result);
      setPaymentSettingsMessage("QR image ready to upload.");
    };
    reader.readAsDataURL(file);
  };
  const selectPaymentQr = (e) => {
    const input = e.currentTarget;
    const file = input.files && input.files[0];
    input.value = "";
    loadPaymentQrFile(file);
  };
  const savePaymentSettings = () => {
    const mobileNumber = paymentMobileNumber.trim();
    if (
      mobileNumber &&
      !/^\+?[0-9\s()-]{7,20}$/.test(mobileNumber)
    ) {
      setPaymentSettingsError(true);
      setPaymentSettingsMessage("Enter a valid payment mobile number.");
      return;
    }
    if (!paymentQrCode && !mobileNumber) {
      setPaymentSettingsError(true);
      setPaymentSettingsMessage("Upload a QR code or enter a mobile number.");
      return;
    }
    setStorage((current) => ({
      ...current,
      paymentSettings: { qrCode: paymentQrCode, mobileNumber },
    }));
    setPaymentSettingsError(false);
    setPaymentSettingsMessage("Payment details uploaded successfully.");
    log("admin", user.name, "Updated student payment details", {
      qrCodeConfigured: Boolean(paymentQrCode),
      mobileNumberConfigured: Boolean(mobileNumber),
    });
  };
  const uploadBookCover = (book, e) => {
    const input = e.currentTarget;
    const file = input.files && input.files[0];
    input.value = "";
    if (!file || book.cover) return;
    setBookCoverUploads((current) => ({ ...current, [book.id]: { status: "uploading" } }));
    squareCoverFromFile(file).then(
      (coverImage) => {
        setBooks((current) =>
          current.map((item) => (item.id === book.id && !item.cover ? { ...item, cover: coverImage } : item)),
        );
        setBookCoverUploads((current) => ({ ...current, [book.id]: { status: "done" } }));
      },
      (error) => {
        setBookCoverUploads((current) => ({
          ...current,
          [book.id]: { status: "error", message: error.message },
        }));
      },
    );
  };
  const uploadBookDigitalCopy = async (book, e) => {
    const input = e.currentTarget;
    const file = input.files && input.files[0];
    input.value = "";
    if (!file || book.pdfId) return;
    setBookPdfUploads((current) => ({ ...current, [book.id]: { status: "uploading" } }));
    try {
      const result = await uploadBookPdf(book.id, file);
      onStateVersion(result.version);
      let extractedCover = "";
      let uploadMessage = "PDF uploaded and available in Digital Library.";
      let status = "done";
      try {
        extractedCover = await extractPdfCover(file);
        uploadMessage = "PDF uploaded; first-page cover assigned to " + book.title + ".";
      } catch (error) {
        status = "warning";
        uploadMessage = "PDF uploaded, but cover extraction failed: " + error.message;
      }
      setBooks((current) =>
        current.map((item) =>
          item.id === book.id
            ? {
                ...item,
                pdfId: result.pdfId,
                ...(extractedCover ? { cover: extractedCover } : {}),
              }
            : item,
        ),
      );
      setBookPdfUploads((current) => ({
        ...current,
        [book.id]: { status, message: uploadMessage },
      }));
    } catch (error) {
      setBookPdfUploads((current) => ({
        ...current,
        [book.id]: { status: "error", message: error.message },
      }));
    }
  };
  const importBooksFromPdf = async (e) => {
    const input = e.currentTarget;
    const file = input.files && input.files[0];
    input.value = "";
    if (!file) return;
    if (!/\.pdf$/i.test(file.name) && !/pdf/i.test(file.type)) {
      setBookImportError(true);
      setBookImportMessage("Please select a PDF file.");
      return;
    }
    if (addingBook || importingBooks) return;
    setImportingBooks(true);
    setBookImportError(false);
    setBookImportMessage("Reading PDF and checking book details…");
    try {
      const records = await readBooksFromPdf(file);
      const usedBookIds = new Set(books.map((book) => String(book.id)));
      let nextBookId = Date.now();
      const importedBooks = records.map(({ title, author, cat, cover }) => {
        while (usedBookIds.has(String(nextBookId))) nextBookId++;
        const book = {
          id: nextBookId,
          title,
          author,
          cat,
          copies: 1,
          total: 1,
          endDate: "",
          fine: 0,
          cover: cover || "",
          by: null,
        };
        usedBookIds.add(String(nextBookId));
        nextBookId++;
        return book;
      });
      const nextBooks = [...books];
      const existingByTitle = new Map();
      const existingByKey = new Map();
      const normalizeImportValue = (value) =>
        String(value || "").trim().toLowerCase().replace(/\s+/g, " ");
      const importTitleKey = (book) => normalizeImportValue(book.title);
      const importKey = (book) =>
        [importTitleKey(book), normalizeImportValue(book.author)].join("\u0000");
      nextBooks.forEach((book, index) => {
        const title = importTitleKey(book);
        if (!existingByTitle.has(title)) existingByTitle.set(title, []);
        existingByTitle.get(title).push(index);
        const key = importKey(book);
        if (!existingByKey.has(key)) existingByKey.set(key, []);
        existingByKey.get(key).push(index);
      });
      let addedCount = 0;
      let updatedCount = 0;
      let appliedCoverCount = 0;
      for (const importedBook of importedBooks) {
        const key = importKey(importedBook);
        const titleMatches = existingByTitle.get(importTitleKey(importedBook));
        const matchingIndices =
          existingByKey.get(key) ||
          (titleMatches && titleMatches.length === 1 ? titleMatches : null);
        if (matchingIndices) {
          for (const index of matchingIndices) {
            const existingBook = nextBooks[index];
            const addCover = Boolean(
              importedBook.cover && importedBook.cover !== existingBook.cover,
            );
            nextBooks[index] = {
              ...existingBook,
              title: importedBook.title,
              author: importedBook.author,
              cat: importedBook.cat,
              ...(addCover ? { cover: importedBook.cover } : {}),
            };
            if (addCover) appliedCoverCount++;
          }
          updatedCount++;
        } else {
          const newIndex = nextBooks.length;
          existingByKey.set(key, [newIndex]);
          if (!existingByTitle.has(importTitleKey(importedBook))) {
            existingByTitle.set(importTitleKey(importedBook), []);
          }
          existingByTitle.get(importTitleKey(importedBook)).push(newIndex);
          nextBooks.push(importedBook);
          if (importedBook.cover) appliedCoverCount++;
          addedCount++;
        }
      }
      setBooks(nextBooks);
      log(
        "admin",
        user.name,
        "Imported " + importedBooks.length + " books from PDF",
        {
          file: file.name,
          count: importedBooks.length,
          covers: appliedCoverCount,
          added: addedCount,
          updated: updatedCount,
        },
      );
      setBookImportMessage(
        `Imported ${importedBooks.length} records into Books in Catalog: ${addedCount} added, ${updatedCount} matched and updated, ${appliedCoverCount} PDF covers added or refreshed. New books start with 1 copy and ₹0/day fine.`,
      );
    } catch (error) {
      setBookImportError(true);
      setBookImportMessage("Could not import PDF: " + error.message);
    } finally {
      setImportingBooks(false);
    }
  };
  const add = async () => {
    if (addingBook || importingBooks) return;
    if (!ti.trim() || !au.trim() || !nc || fn === "")
      return setMsg(
        "Please fill all book details: title, author, copies and fine.",
      );
    if (!(Number(nc) >= 1) || Number(fn) < 0)
      return setMsg("Copies must be at least 1 and fine cannot be negative.");
    if (!ed) return setMsg("Please select an end date.");
    if (ed < today()) return setMsg("End date cannot be in the past.");
    window.clearTimeout(bookAddedTimer.current);
    setBookAdded(false);
    setAddingBook(true);
    setMsg("");
    try {
      await new Promise((resolve) => window.setTimeout(resolve, 700));
      setBooks([
        ...books,
        {
          id: Date.now(),
          title: ti.trim(),
          author: au.trim(),
          cat: cat.trim(),
          copies: Math.floor(Number(nc)),
          total: Math.floor(Number(nc)),
          endDate: ed,
          fine: Number(fn),
          cover,
          by: null,
        },
      ]);
      log(
        "admin",
        user.name,
        'Added book "' +
          ti.trim() +
          '" with ' +
          nc +
          " " +
          (Number(nc) === 1 ? "copy" : "copies"),
        {
          book: ti.trim(),
          author: au.trim(),
          cat: cat.trim(),
          copies: Math.floor(Number(nc)),
          endDate: ed,
          fine: Number(fn),
        },
      );
      setTi("");
      setAu("");
      setCat("");
      setNc("");
      setEd("");
      setFn("");
      setCover("");
      setCoverMessage("");
      setCoverError(false);
      setBookAdded(true);
      bookAddedTimer.current = window.setTimeout(() => setBookAdded(false), 1800);
    } finally {
      setAddingBook(false);
    }
  };
  const issue = () => {
    const student = findStudent(roll);
    if (!student) return setMsg("No student found with that roll number.");
    const r = student.roll;
    const b = free.find((x) => String(x.id) === bid);
    if (!b) return setMsg("Select an available book.");
    if (cp(b) < 1) return setMsg("No copies of this book are available.");
    setBooks(books.map((x) => (x.id === b.id ? { ...x, by: r, copies: cp(x) - 1 } : x)));
    setRoll("");
    setBid("");
    setMsg("Book issued to " + nameOf(r) + ".");
  };
  const returnBook = (id) => {
    const bk = books.find((b) => b.id === id);
    setBooks(
      books.map((b) =>
        b.id === id && b.by ? { ...b, by: null, copies: giveBack(b) } : b,
      ),
    );
    setMsg("Book marked as returned.");
    log(
      "admin",
      user.name,
      'Marked "' + (bk ? bk.title : "") + '" as returned',
    );
  };
  const removeStudent = (r) => {
    log("admin", user.name, "Removed student " + nameOf(r) + " (" + r + ")");
    setUsers(users.filter((u) => u.role !== "student" || u.roll !== r));
    setBooks(books.map((b) => (b.by === r ? { ...b, by: null, copies: giveBack(b) } : b)));
    setFines(fines.filter((f) => f.roll !== r));
    setBookings(bookings.filter((x) => x.roll !== r));
    setIssues(issues.filter((x) => x.roll !== r));
  };
  const addFine = () => {
    const student = findStudent(fr),
      amt = Number(fa);
    if (!student) return setMsg("No student found with that roll number.");
    const r = student.roll;
    if (!amt || amt <= 0) return setMsg("Enter a valid fine amount.");
    setFines([
      ...fines,
      {
        id: Date.now(),
        roll: r,
        amount: amt,
        reason: fw.trim() || "Late return",
        paid: false,
      },
    ]);
    log(
      "admin",
      user.name,
      "Recorded a fine of ₹" + amt + " for " + nameOf(r) + " (" + r + ")",
    );
    setFr("");
    setFa("");
    setFw("");
    setMsg("Fine recorded for " + nameOf(r) + ".");
  };
  const [aobBookName, setAobBookName] = useState("");
  const [aobRackName, setAobRackName] = useState("");
  const [aobCurrentAddress, setAobCurrentAddress] = useState("");
  const [aobError, setAobError] = useState("");
  const addAobEntry = (e) => {
    e.preventDefault();
    const entry = {
      id: Date.now(),
      bookName: aobBookName.trim(),
      rackName: aobRackName.trim(),
      currentAddress: aobCurrentAddress.trim(),
    };
    if (!entry.bookName || !entry.rackName || !entry.currentAddress) {
      setAobError("Please fill in the book name, rack name, and current address.");
      return;
    }
    setStorage({ ...storage, aobEntries: [...aobEntries, entry] });
    log("admin", user.name, 'Added AOB entry for "' + entry.bookName + '"', entry);
    setAobError("");
    setAobBookName("");
    setAobRackName("");
    setAobCurrentAddress("");
    setMsg("AOB entry added.");
  };
  const total = fines.reduce((s, f) => s + f.amount, 0),
    paid = fines.filter((f) => f.paid).reduce((s, f) => s + f.amount, 0);
  const reviewPaymentRequest = async (paymentRequest, decision) => {
    setPaymentReviewMessage("");
    setPaymentReviewError(false);
    setReviewingPaymentRequest(paymentRequest.id);
    try {
      const result = await request(
        "/payment-requests/" + encodeURIComponent(paymentRequest.id) + "/decision",
        {
          method: "POST",
          body: JSON.stringify({ decision }),
        },
      );
      setPaymentRequests(result.paymentRequests || []);
      if (Array.isArray(result.fines)) setFines(result.fines);
      if (Array.isArray(result.history)) setHistory(result.history);
      if (result.version != null) onStateVersion(result.version);
      setPaymentReviewMessage(
        decision === "confirm"
          ? "Payment verified and fine marked paid."
          : "Payment request rejected.",
      );
    } catch (error) {
      setPaymentReviewError(true);
      setPaymentReviewMessage(error.message);
    } finally {
      setReviewingPaymentRequest("");
    }
  };
  const stat = (l, v) =>
    html`<div class="card" key=${l}>
      <p>${l}</p>
      <h2 style=${{ margin: "6px 0 0" }}>${v}</h2>
    </div>`;
  let body = null;
  if (page === "dash") {
    body = html`<div>
      <div class="card student-directory">
        <div class="student-directory-header">
          <h3 class="student-directory-title">Registered Students</h3>
        </div>
        <div class="admin-book-search" role="search">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="10.8" cy="10.8" r="6.8"></circle>
              <path d="m16 16 5 5"></path>
            </svg>
            <input
              type="search"
              aria-label="Search students by roll number"
              placeholder="Search by student roll number..."
              value=${studentSearch}
              onInput=${(e) => {
                setStudentSearch(e.target.value);
                setStudentFilter(e.target.value.trim().toLowerCase());
              }}
            />
            ${studentSearch &&
            html`<button
              type="button"
              class="admin-book-search-clear"
              aria-label="Clear student search"
              onClick=${() => {
                setStudentSearch("");
                setStudentFilter("");
              }}
            >×</button>`}
        </div>
        ${students.length
          ? visibleStudents.length
            ? html`<div class="student-card-grid">
              ${visibleStudents.map(
                (s) =>
                  html`<article class="student-card" key=${s.roll}>
                    <div class="student-card-details">
                      <p><span>Name:</span> <strong>${s.name || "-"}</strong></p>
                      <p><span>Roll No:</span> <strong>${s.roll || "-"}</strong></p>
                      <p><span>Email:</span> <strong>${s.email || "-"}</strong></p>
                      <p><span>Year:</span> <strong>${s.year || "-"}</strong></p>
                      <p><span>Department:</span> <strong>${s.dept || "-"}</strong></p>
                      <p><span>Section:</span> <strong>${s.section || "-"}</strong></p>
                    </div>
                    <button class="btn alt" onClick=${() => removeStudent(s.roll)}>Remove</button>
                  </article>`,
              )}
            </div>`
            : html`<p class="mut" style=${{ marginTop: 10 }}>
              No students match that roll number.
            </p>`
          : html`<p class="mut" style=${{ marginTop: 10 }}>
              No students have registered yet.
            </p>`}
      </div>
      <div class="card booking-directory" style=${{ marginTop: 16 }}>
        <div class="student-directory-header">
          <h3 class="student-directory-title">Booking Confirm Details</h3>
        </div>
        <div class="admin-book-search" role="search">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="10.8" cy="10.8" r="6.8"></circle>
              <path d="m16 16 5 5"></path>
            </svg>
            <input
              type="search"
              aria-label="Search bookings by roll number"
              placeholder="Search bookings by student roll number..."
              value=${bookingSearch}
              onInput=${(e) => {
                setBookingSearch(e.target.value);
                setBookingFilter(e.target.value.trim().toLowerCase());
              }}
            />
            ${bookingSearch &&
            html`<button
              type="button"
              class="admin-book-search-clear"
              aria-label="Clear booking search"
              onClick=${() => {
                setBookingSearch("");
                setBookingFilter("");
              }}
            >×</button>`}
        </div>
        ${bookings.length
          ? visibleBookings.length
            ? html`<div class="student-card-grid">
              ${visibleBookings.map((x) => {
                const student = profileOf(x.roll);
                return html`<article class="student-card booking-card" key=${x.id}>
                  <button
                    type="button"
                    class="booking-card-delete"
                    aria-label=${"Delete booking for " + (x.name || student.name || x.roll || "student")}
                    title="Delete booking"
                    onClick=${() => {
                      setBookings(bookings.filter((booking) => booking.id !== x.id));
                      log(
                        "admin",
                        user.name,
                        'Removed booking for "' +
                          (x.name || student.name || x.roll) +
                          '" (' +
                          x.roll +
                          ') for "' +
                          (x.title || "book") +
                          '"',
                      );
                    }}
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M4 7h16"></path>
                      <path d="M10 11v6"></path>
                      <path d="M14 11v6"></path>
                      <path d="M5 7l1 14h12l1-14"></path>
                      <path d="M9 7V4h6v3"></path>
                    </svg>
                  </button>
                  <div class="student-card-details">
                    <p><span>Name:</span> <strong>${x.name || student.name || "-"}</strong></p>
                    <p><span>Roll No:</span> <strong>${x.roll || "-"}</strong></p>
                    <p><span>College Email:</span> <strong>${student.email || x.email || "-"}</strong></p>
                    <p><span>Year:</span> <strong>${student.year || "-"}</strong></p>
                    <p><span>Department:</span> <strong>${student.dept || "-"}</strong></p>
                    <p><span>Section:</span> <strong>${student.section || "-"}</strong></p>
                    <p><span>Book:</span> <strong>${x.title || "-"}</strong></p>
                    <p><span>Copies:</span> <strong>${x.copies || 1}</strong></p>
                    <p><span>Start Date:</span> <strong>${fd(x.start)}</strong></p>
                    <p><span>Due Date:</span> <strong>${fd(x.due)}</strong></p>
                    <p><span>Status:</span> <strong style=${{
                      color: x.fineAccepted ? "#16a34a" : "#e5484d",
                    }}>${x.fineAccepted ? "Fine accepted" : "Fine not accepted"}</strong></p>
                  </div>
                </article>`;
              })}
            </div>`
            : html`<p class="mut" style=${{ marginTop: 10 }}>
              No bookings match that roll number.
            </p>`
          : html`<p class="mut" style=${{ marginTop: 10 }}>
              No bookings confirmed yet.
            </p>`}
      </div>
    </div>`;
  } else if (page === "aob") {
    body = html`<div>
      <form class="card" style=${{ marginBottom: 16 }} onSubmit=${addAobEntry}>
        <b>Add AOB entry</b>
        ${aobError && html`<div class="err" role="alert" style=${{ marginTop: 10 }}>${aobError}</div>`}
        <div class="row" style=${{ marginTop: 10 }}>
          <div style=${{ flex: 1, minWidth: 180 }}>
            <label for="aob-book-name">Book Name</label>
            <input
              id="aob-book-name"
              placeholder="Enter book name"
              value=${aobBookName}
              onInput=${(e) => setAobBookName(e.target.value)}
              required
            />
          </div>
          <div style=${{ flex: 1, minWidth: 180 }}>
            <label for="aob-rack-name">Rack Name</label>
            <input
              id="aob-rack-name"
              placeholder="Enter rack name"
              value=${aobRackName}
              onInput=${(e) => setAobRackName(e.target.value)}
              required
            />
          </div>
          <div style=${{ flex: 1, minWidth: 180 }}>
            <label for="aob-current-address">Current Address</label>
            <input
              id="aob-current-address"
              placeholder="Enter current address"
              value=${aobCurrentAddress}
              onInput=${(e) => setAobCurrentAddress(e.target.value)}
              required
            />
          </div>
        </div>
        <button class="btn" type="submit" style=${{ marginTop: 14 }}>Add</button>
      </form>
      <div class="card">
        <b>AOB Entries</b>
        ${aobEntries.length
          ? html`<div class="student-card-grid" style=${{ marginTop: 12 }}>
              ${aobEntries.map(
                (entry) =>
                  html`<article class="student-card" key=${entry.id}>
                    <div class="student-card-details">
                      <p><span>Book Name:</span> <strong>${entry.bookName}</strong></p>
                      <p><span>Rack Name:</span> <strong>${entry.rackName}</strong></p>
                      <p><span>Current Address:</span> <strong>${entry.currentAddress}</strong></p>
                    </div>
                  </article>`,
              )}
            </div>`
          : html`<p class="mut" style=${{ marginTop: 10 }}>No AOB entries have been added yet.</p>`}
      </div>
    </div>`;
  } else if (page === "books") {
    body = html`<div>
      <div style=${{ display: "flex", justifyContent: "flex-end", marginBottom: 12 }}>
        <input
          ref=${bookImportInput}
          type="file"
          accept=".pdf,application/pdf"
          hidden
          disabled=${addingBook || importingBooks}
          onChange=${importBooksFromPdf}
        />
        <button
          class="btn"
          type="button"
          disabled=${addingBook || importingBooks}
          onClick=${() => bookImportInput.current && bookImportInput.current.click()}
        >
          ${importingBooks ? "Reading PDF…" : "Upload PDF"}
        </button>
      </div>
      ${bookImportMessage &&
      html`<p
        class=${bookImportError ? "err book-import-status" : importingBooks ? "mut book-import-status" : "ok book-import-status"}
        role=${bookImportError ? "alert" : "status"}
      >${bookImportMessage}</p>`}
      <div class="card admin-book-form" style=${{ marginBottom: 16 }}>
        <div class="book-import-divider"><span>OR ADD ONE BOOK MANUALLY</span></div>
        <div class="row" style=${{ marginTop: 4 }}>
          <div style=${{ flex: 1, minWidth: 150 }}>
            <label>Book Title</label
            ><input
              placeholder="Title"
              disabled=${addingBook || importingBooks}
              value=${ti}
              onInput=${(e) => setTi(e.target.value)}
            />
          </div>
          <div style=${{ flex: 1, minWidth: 150 }}>
            <label>Author</label
            ><input
              placeholder="Author"
              disabled=${addingBook || importingBooks}
              value=${au}
              onInput=${(e) => setAu(e.target.value)}
            />
          </div>
          <div style=${{ flex: 1, minWidth: 150 }}>
            <label>Category</label
            ><input
              placeholder="Category"
              disabled=${addingBook || importingBooks}
              value=${cat}
              onInput=${(e) => setCat(e.target.value)}
            />
          </div>
          <div style=${{ flex: 1, minWidth: 150 }}>
            <label>No. of Copies Available</label
            ><input
              type="number"
              min="1"
              placeholder="e.g. 5"
              disabled=${addingBook || importingBooks}
              value=${nc}
              onInput=${(e) => setNc(e.target.value)}
            />
          </div>
          <div style=${{ flex: 1, minWidth: 150 }}>
            <label>Fine per Day (₹)</label
            ><input
              type="number"
              min="0"
              placeholder="e.g. 5"
              disabled=${addingBook || importingBooks}
              value=${fn}
              onInput=${(e) => setFn(e.target.value)}
            />
          </div>
          <div style=${{ flex: 1, minWidth: 150 }}>
            <label>End Date</label
            ><input
              type="date"
              min=${today()}
              disabled=${addingBook || importingBooks}
              value=${ed}
              onInput=${(e) => setEd(e.target.value)}
            />
          </div>
          <div class="book-cover-upload">
            <label>Upload Book Cover Page</label>
            <input type="file" accept="image/*" disabled=${addingBook || importingBooks} onChange=${selectCover} />
            <small class="mut">Entire cover is fitted into a high-resolution square without cropping.</small>
            ${coverMessage && html`<small class=${coverError ? "err" : "ok"}>${coverMessage}</small>`}
            ${cover &&
            html`<div class="book-cover-preview">
              <${BookCover} src=${cover} title=${ti || "Book"} />
            </div>`}
          </div>
        </div>
        <button class="btn" style=${{ marginTop: 14 }} onClick=${add} disabled=${addingBook || importingBooks}>
          Add Book
        </button>
      </div>
      <div class="card book-directory book-directory--admin">
        <div class="admin-book-directory-heading">
          <div>
            <span class="admin-book-eyebrow">LIBRARY CATALOG</span>
            <h3 class="student-directory-title">Books in Catalog</h3>
          </div>
          <span class="admin-book-count">${books.length} ${books.length === 1 ? "book" : "books"}</span>
        </div>
        <div class="admin-book-search" role="search">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="10.8" cy="10.8" r="6.8"></circle>
            <path d="m16 16 5 5"></path>
          </svg>
          <input
            type="search"
            aria-label="Search catalog by book title, author, or category"
            placeholder="Search for books, authors, or genres..."
            value=${catalogSearch}
            onInput=${(e) => setCatalogSearch(e.target.value)}
          />
          ${catalogSearch &&
          html`<button
            type="button"
            class="admin-book-search-clear"
            aria-label="Clear catalog search"
            onClick=${() => setCatalogSearch("")}
          >×</button>`}
        </div>
        ${books.length
          ? visibleCatalogBooks.length
            ? html`<div class="student-card-grid book-card-grid">
              ${visibleCatalogBooks.map(
                (b) =>
                  html`<article class="student-card book-card admin-book-card" key=${b.id} data-book-id=${String(b.id)}>
                    <div
                      class="admin-book-open"
                      role="button"
                      tabindex="0"
                      aria-label=${"View details for " + b.title}
                      onClick=${() => setSelectedBookId(b.id)}
                      onKeyDown=${(e) => {
                        if (e.currentTarget !== e.target) return;
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setSelectedBookId(b.id);
                        }
                      }}
                    >
                      <${BookCover} src=${b.cover} title=${b.title} />
                      <div class="student-card-details">
                        <p class="book-card-title"><span>Title:</span> <strong>${b.title}</strong></p>
                        <p><span>Author:</span> <strong>${b.author}</strong></p>
                        <p><span>Category:</span> <strong>${b.cat || "-"}</strong></p>
                        <p><span>Available / Total:</span> <strong>${cp(b)} / ${tot(b, bookings)}</strong></p>
                      </div>
                      <span class="admin-book-view-hint">Open book details <span aria-hidden="true">↗</span></span>
                    </div>
                    <details class="admin-book-file-actions">
                      <summary>Manage cover and PDF</summary>
                      ${b.cover
                        ? html`<small class="admin-book-file-status">Cover uploaded.</small>`
                        : html`<div class="book-card-cover-upload">
                            <label>Upload cover page</label>
                            <input
                              type="file"
                              accept="image/*"
                              disabled=${bookCoverUploads[b.id]?.status === "uploading"}
                              onChange=${(e) => uploadBookCover(b, e)}
                            />
                            <small class=${bookCoverUploads[b.id]?.status === "error" ? "err" : "mut"}>
                              ${bookCoverUploads[b.id]?.status === "uploading"
                                ? "Preparing cover…"
                                : bookCoverUploads[b.id]?.message || "Select an image to add a cover."}
                            </small>
                          </div>`}
                      ${b.pdfId
                        ? html`<small class=${bookPdfUploads[b.id]?.status === "warning" ? "err" : "ok"}>
                            ${bookPdfUploads[b.id]?.message || "PDF uploaded and available in Digital Library."}
                          </small>`
                        : html`<div class="book-card-cover-upload">
                            <label>Upload Digital Book PDF</label>
                            <input
                              type="file"
                              accept="application/pdf,.pdf"
                              disabled=${bookPdfUploads[b.id]?.status === "uploading"}
                              onChange=${(e) => uploadBookDigitalCopy(b, e)}
                            />
                            <small class=${bookPdfUploads[b.id]?.status === "error" ? "err" : "mut"}>
                              ${bookPdfUploads[b.id]?.status === "uploading"
                                ? "Uploading PDF…"
                                : bookPdfUploads[b.id]?.message || "Select a PDF file."}
                            </small>
                          </div>`}
                    </details>
                    <button
                      class="btn alt"
                      onClick=${() => {
                        setBooks(books.filter((x) => x.id !== b.id));
                        setBookings(bookings.filter((x) => x.bookId !== b.id));
                        setIssues(issues.filter((x) => x.bookId !== b.id));
                        log("admin", user.name, 'Removed book "' + b.title + '"', { book: b.title });
                      }}
                    >
                      Remove
                    </button>
                  </article>`,
              )}
            </div>`
            : html`<p class="admin-book-empty">No books match “${catalogSearch}”.</p>`
          : html`<p class="admin-book-empty">No books have been added yet.</p>`}
      </div>
    </div>`;
  } else if (page === "issue") {
    body = html`<div>
      <div class="card tw">
        <b>Issue Requests</b>${issues.length
          ? html`<table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Roll No</th>
                  <th>College Email</th>
                  <th>Year</th>
                  <th>Department</th>
                  <th>Section</th>
                  <th>Book</th>
                  <th>Note</th>
                  <th>Submitted On</th>
                  <th>Status</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                ${issues.map(
                  (x) =>
                    html`<tr key=${x.id}>
                      <td>${x.name}</td>
                      <td>${x.roll}</td>
                      <td>${profileOf(x.roll).email || x.email || "-"}</td>
                      <td>${profileOf(x.roll).year || "-"}</td>
                      <td>${profileOf(x.roll).dept || "-"}</td>
                      <td>${profileOf(x.roll).section || "-"}</td>
                      <td>${x.title}</td>
                      <td>${x.note || "-"}</td>
                      <td>${fd(x.start)}</td>
                      <td
                        style=${{
                          color: x.accepted ? "#16a34a" : "inherit",
                          fontWeight: 700,
                        }}
                      >
                        ${x.accepted
                          ? "Accepted (+" + x.added + ")"
                          : "Pending"}
                      </td>
                      <td style=${{ whiteSpace: "nowrap" }}>
                        ${!x.accepted &&
                        html`<button
                          class="btn"
                          onClick=${() => {
                            setAcc(x);
                            setAddN("");
                            setAddEnd(
                              (books.find((b) => b.id === x.bookId) || {})
                                .endDate || "",
                            );
                            setAerr("");
                          }}
                        >
                          Accepted
                        </button>`}${" "}<button
                          class="btn alt"
                          onClick=${() => {
                            setIssues(issues.filter((y) => y.id !== x.id));
                            log(
                              "admin",
                              user.name,
                              "Removed the issue request of " +
                                x.name +
                                " (" +
                                x.roll +
                                ') for "' +
                                x.title +
                                '"',
                            );
                          }}
                        >
                          Remove
                        </button>
                      </td>
                    </tr>`,
                )}
              </tbody>
            </table>`
          : html`<p class="mut" style=${{ marginTop: 10 }}>
              No issue requests yet.
            </p>`}
      </div>
    </div>`;
  } else if (page === "return") {
    body = html`<div class="card tw">
      <b>Currently issued books</b>${issued.length
        ? html`<table>
            <thead>
              <tr>
                <th>Book</th>
                <th>Student</th>
                <th>Roll No</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              ${issued.map(
                (b) =>
                  html`<tr key=${b.id}>
                    <td>${b.title}</td>
                    <td>${nameOf(b.by)}</td>
                    <td>${b.by}</td>
                    <td>
                      <button class="btn alt" onClick=${() => returnBook(b.id)}>
                        Mark Returned
                      </button>
                    </td>
                  </tr>`,
              )}
            </tbody>
          </table>`
        : html`<p class="mut" style=${{ marginTop: 10 }}>
            No books are currently issued.
          </p>`}
    </div>`;
  } else if (page === "history") {
    const when = (h) => new Date(h.at).toLocaleString();
    const studentRows = history.filter((h) => h.by === "student"),
      adminRows = history.filter((h) => h.by === "admin"),
      paymentRows = history.filter((h) => {
        const data = h.data || {};
        return (
          data.action === "fine-payment" ||
          /paid a fine of|marked the fine of .* as paid/i.test(String(h.text || ""))
        );
      });
    const studentTable = html`<div class="card tw">
      <b>Student Activity</b>${studentRows.length
        ? html`<table>
            <thead>
              <tr>
                <th>Date and Time</th>
                <th>Name</th>
                <th>Roll No</th>
                <th>College Email</th>
                <th>Year</th>
                <th>Department</th>
                <th>Section</th>
                <th>Activity</th>
                <th>Book</th>
                <th>Copies</th>
                <th>Start Date</th>
                <th>Return Date</th>
                <th>Fine Status</th>
              </tr>
            </thead>
            <tbody>
              ${studentRows.map((h) => {
                const d = h.data || {},
                  u = userOf(d.roll) || users.find((x) => x.name === h.actor) || {};
                return html`<tr key=${h.id}>
                  <td style=${{ whiteSpace: "nowrap" }}>${when(h)}</td>
                  <td>${h.actor}</td>
                  <td>${d.roll || u.roll || "-"}</td>
                  <td>${u.email || d.email || "-"}</td>
                  <td>${u.year || "-"}</td>
                  <td>${u.dept || "-"}</td>
                  <td>${u.section || "-"}</td>
                  <td>${h.text}</td>
                  <td>${d.book || "-"}</td>
                  <td>${d.copies == null ? "-" : d.copies}</td>
                  <td>${d.start ? fd(d.start) : "-"}</td>
                  <td>${d.due ? fd(d.due) : "-"}</td>
                  <td
                    style=${{
                      fontWeight: 700,
                      color:
                        d.fine === "Fine accepted"
                          ? "#16a34a"
                          : d.fine
                            ? "#e5484d"
                            : "inherit",
                    }}
                  >
                    ${d.fine || "-"}
                  </td>
                </tr>`;
              })}
            </tbody>
          </table>`
        : html`<p class="mut" style=${{ marginTop: 10 }}>
            No student activity recorded yet.
          </p>`}
    </div>`;
    const adminTable = html`<div class="card tw">
      <b>Administrator Activity</b>${adminRows.length
        ? html`<table>
            <thead>
              <tr>
                <th>Date and Time</th>
                <th>Name</th>
                <th>Activity</th>
                <th>Book</th>
                <th>Author</th>
                <th>Category</th>
                <th>Copies</th>
                <th>End Date</th>
                <th>Fine per Day</th>
              </tr>
            </thead>
            <tbody>
              ${adminRows.map((h) => {
                const d = h.data || {};
                return html`<tr key=${h.id}>
                  <td style=${{ whiteSpace: "nowrap" }}>${when(h)}</td>
                  <td>${h.actor}</td>
                  <td>${h.text}</td>
                  <td>${d.book || "-"}</td>
                  <td>${d.author || "-"}</td>
                  <td>${d.cat || "-"}</td>
                  <td>${d.copies == null ? "-" : d.copies}</td>
                  <td>${d.endDate ? fd(d.endDate) : "-"}</td>
                  <td>${d.fine == null ? "-" : "₹" + d.fine}</td>
                </tr>`;
              })}
            </tbody>
          </table>`
        : html`<p class="mut" style=${{ marginTop: 10 }}>
            No administrator activity recorded yet.
          </p>`}
    </div>`;
    const paymentTable = html`<div class="card tw">
      <b>Payment History</b>${paymentRows.length
          ? html`<table>
              <thead>
                <tr>
                  <th>Date and Time</th>
                  <th>Paid By</th>
                  <th>Student</th>
                  <th>Roll No</th>
                  <th>Reason</th>
                  <th>Amount</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                ${paymentRows.map((h) => {
                  const data = h.data || {};
                  const text = String(h.text || "");
                  const amountMatch = text.match(/₹\s*([\d,]+(?:\.\d+)?)/);
                  const rollMatch = text.match(/\(([^()]*)\)\s*$/);
                  const roll = data.roll || (rollMatch && rollMatch[1]) || "";
                  const student = userOf(roll);
                  const amount =
                    data.amount != null ? data.amount : amountMatch ? amountMatch[1] : null;
                  return html`<tr key=${h.id}>
                    <td style=${{ whiteSpace: "nowrap" }}>${when(h)}</td>
                    <td>${h.actor || "-"}</td>
                    <td>${student ? student.name : h.by === "student" ? h.actor : "-"}</td>
                    <td>${roll || "-"}</td>
                    <td>${data.reason || "-"}</td>
                    <td>${amount == null ? "-" : "₹" + amount}</td>
                    <td>Paid</td>
                  </tr>`;
                })}
              </tbody>
            </table>`
          : html`<p class="mut" style=${{ marginTop: 10 }}>
              No payments recorded yet.
            </p>`}
    </div>`;
    body = html`<div>
      <div class="row" style=${{ marginBottom: 16 }}>
        <button
          class=${htab === "student" ? "btn" : "btn alt"}
          onClick=${() => setHtab(htab === "student" ? "" : "student")}
        >
          Student Activity
        </button>
        <button
          class=${htab === "admin" ? "btn" : "btn alt"}
          onClick=${() => setHtab(htab === "admin" ? "" : "admin")}
        >
          Administrator Activity
        </button>
        <button
          class=${htab === "payment" ? "btn" : "btn alt"}
          onClick=${() => setHtab(htab === "payment" ? "" : "payment")}
        >
          Payment History
        </button>
      </div>
      ${htab === "" &&
      html`<p class="mut">
        Click Student Activity, Administrator Activity, or Payment History to view a table.
      </p>`}
      ${htab === "student" && studentTable}${htab === "admin" && adminTable}${htab === "payment" && paymentTable}
    </div>`;
  } else if (page === "settings") {
    body = html`<div class="card student-payment-settings">
      <div class="student-payment-settings-heading">
        <span class="student-payment-settings-accent" aria-hidden="true"></span>
        <div>
          <h3>Student Fine Payment Details</h3>
        </div>
      </div>
      <div class="student-payment-settings-grid">
        <section class="student-payment-settings-panel">
          <div class="student-payment-settings-panel-heading">
            <span class="student-payment-settings-icon" aria-hidden="true">☎</span>
            <div>
              <label for="student-payment-mobile">Mobile Number for Payment</label>
              <small>Enter your UPI registered mobile number</small>
            </div>
          </div>
          <div class="student-payment-number-input">
            <span aria-hidden="true">☎</span>
            <input
              id="student-payment-mobile"
              type="tel"
              placeholder="e.g. +91 9876543210"
              value=${paymentMobileNumber}
              onInput=${(e) => setPaymentMobileNumber(e.target.value)}
            />
          </div>
        </section>
        <section class="student-payment-settings-panel">
          <div class="student-payment-settings-panel-heading">
            <span class="student-payment-settings-icon qr" aria-hidden="true">▦</span>
            <div>
              <b>Payment QR Code</b>
              <small>Upload a QR code image</small>
            </div>
          </div>
          <input
            ref=${paymentQrInput}
            type="file"
            accept="image/*"
            hidden
            disabled=${Boolean(paymentQrCode)}
            onChange=${selectPaymentQr}
          />
          <button
            class="student-payment-qr-dropzone"
            type="button"
            disabled=${Boolean(paymentQrCode)}
            onClick=${() => paymentQrInput.current && paymentQrInput.current.click()}
            onDragOver=${(e) => e.preventDefault()}
            onDrop=${(e) => {
              e.preventDefault();
              loadPaymentQrFile(e.dataTransfer.files && e.dataTransfer.files[0]);
            }}
          >
            <span class="student-payment-cloud" aria-hidden="true">☁</span>
            <strong>${paymentQrCode ? "QR Image Selected" : "Choose QR Image"}</strong>
            <small>${paymentQrCode ? "Remove the current QR to choose another image." : "or drag and drop here"}</small>
          </button>
          ${paymentQrCode &&
          html`<div class="student-payment-qr-preview">
            <img src=${paymentQrCode} alt="Payment QR code preview" />
            <button
              class="btn red"
              type="button"
              onClick=${() => setPaymentQrCode("")}
            >Remove QR</button>
          </div>`}
        </section>
      </div>
      ${paymentSettingsMessage &&
      html`<p class=${paymentSettingsError ? "err" : "ok"} role=${paymentSettingsError ? "alert" : "status"}>
        ${paymentSettingsMessage}
      </p>`}
      <button class="student-payment-upload-button" type="button" onClick=${savePaymentSettings}>
        <span aria-hidden="true">⇧</span>
        Upload Payment Details
        <span class="student-payment-upload-arrow" aria-hidden="true">→</span>
      </button>
    </div>`;
  } else {
    const visiblePaymentRequests = (paymentRequests || [])
      .slice()
      .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
    body = html`<div>
      <div class="card tw" style=${{ marginBottom: 16 }}>
        <b>Student Payment Requests</b>
        <p class="mut" style=${{ margin: "8px 0 12px" }}>
          Verify each transaction in your payment provider before confirming it. A reference alone is not proof of payment.
        </p>
        ${paymentReviewMessage &&
        html`<p class=${paymentReviewError ? "err" : "ok"} role=${paymentReviewError ? "alert" : "status"}>
          ${paymentReviewMessage}
        </p>`}
        ${visiblePaymentRequests.length
          ? html`<table>
              <thead>
                <tr>
                  <th>Student</th>
                  <th>Roll No</th>
                  <th>Amount</th>
                  <th>Transaction Reference</th>
                  <th>Status</th>
                  <th>Submitted</th>
                  <th>Review</th>
                </tr>
              </thead>
              <tbody>
                ${visiblePaymentRequests.map((paymentRequest) => {
                  const statusLabel = {
                    awaiting_payment: "Awaiting student payment",
                    awaiting_verification: "Awaiting verification",
                    confirmed: "Confirmed",
                    rejected: "Rejected",
                  }[paymentRequest.status] || paymentRequest.status;
                  return html`<tr key=${paymentRequest.id}>
                    <td>${nameOf(paymentRequest.roll)}</td>
                    <td>${paymentRequest.roll}</td>
                    <td>₹${paymentRequest.amount}</td>
                    <td>${paymentRequest.transactionReference || "-"}</td>
                    <td>
                      ${statusLabel}
                      ${paymentRequest.reviewNote &&
                      html`<small class="mut" style=${{ display: "block", marginTop: 4 }}>
                        ${paymentRequest.reviewNote}
                      </small>`}
                    </td>
                    <td>${paymentRequest.submittedAt ? new Date(paymentRequest.submittedAt).toLocaleString() : "-"}</td>
                    <td style=${{ whiteSpace: "nowrap" }}>
                      ${paymentRequest.status === "awaiting_verification" &&
                      html`<button
                        class="btn"
                        disabled=${reviewingPaymentRequest === paymentRequest.id}
                        onClick=${() => reviewPaymentRequest(paymentRequest, "confirm")}
                      >${reviewingPaymentRequest === paymentRequest.id ? "Saving…" : "Confirm Paid"}</button>
                      <button
                        class="btn alt"
                        style=${{ marginLeft: 6 }}
                        disabled=${reviewingPaymentRequest === paymentRequest.id}
                        onClick=${() => reviewPaymentRequest(paymentRequest, "reject")}
                      >Reject</button>`}
                    </td>
                  </tr>`;
                })}
              </tbody>
            </table>`
          : html`<p class="mut" style=${{ marginTop: 10 }}>
              No student payment requests yet.
            </p>`}
      </div>
      <div class="grid" style=${{ margin: "0 0 16px", maxWidth: "none" }}>
        ${stat("Total Fines", "₹" + total)}${stat(
          "Payments Received",
          "₹" + paid,
        )}${stat("Pending", "₹" + (total - paid))}
      </div>
      <div class="card" style=${{ marginBottom: 16 }}>
        <b>Record a fine</b>
        <div class="row" style=${{ marginTop: 10 }}>
          <input
            placeholder="Student roll number"
            value=${fr}
            onInput=${(e) => setFr(e.target.value)}
          />
          <input
            type="number"
            min="1"
            placeholder="Amount (₹)"
            value=${fa}
            onInput=${(e) => setFa(e.target.value)}
          />
          <input
            placeholder="Reason (e.g. Late return)"
            value=${fw}
            onInput=${(e) => setFw(e.target.value)}
          />
          <button class="btn" onClick=${addFine}>Add Fine</button>
        </div>
      </div>
      <div class="card tw">
        <b>Fines and payments</b>${fines.length
          ? html`<table>
              <thead>
                <tr>
                  <th>Student</th>
                  <th>Roll No</th>
                  <th>Reason</th>
                  <th>Amount</th>
                  <th>Status</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                ${fines.map(
                  (f) =>
                    html`<tr key=${f.id}>
                      <td>${nameOf(f.roll)}</td>
                      <td>${f.roll}</td>
                      <td>${f.reason}</td>
                      <td>₹${f.amount}</td>
                      <td>${f.paid ? "Paid" : "Pending"}</td>
                      <td>
                        <button
                          class="btn alt"
                          onClick=${() => {
                            setFines(fines.filter((x) => x.id !== f.id));
                            log(
                              "admin",
                              user.name,
                              "Removed a fine of ₹" +
                                f.amount +
                                " for " +
                                nameOf(f.roll) +
                                " (" +
                                f.roll +
                                ")",
                            );
                          }}
                        >
                          Remove
                        </button>
                      </td>
                    </tr>`,
                )}
              </tbody>
            </table>`
          : html`<p class="mut" style=${{ marginTop: 10 }}>
              No fines recorded yet.
            </p>`}
      </div>
    </div>`;
  }
  return html`<div class=${page === "dash" ? "wrap admin-dashboard" : "wrap"}>
    <${Back} onBack=${onBack} />
    <div class="admin-dashboard-page-header">
      <h2>${titles[page] || "Dashboard"}</h2>
      ${page === "dash" &&
      html`<div class="admin-dashboard-header-actions">
        <input
          ref=${bookImportInput}
          type="file"
          accept=".pdf,application/pdf"
          hidden
          disabled=${addingBook || importingBooks}
          onChange=${importBooksFromPdf}
        />
        <button
          class="btn"
          type="button"
          disabled=${addingBook || importingBooks}
          onClick=${() => bookImportInput.current && bookImportInput.current.click()}
        >
          ${importingBooks ? "Reading PDF…" : "Upload PDF"}
        </button>
      </div>`}
    </div>
    ${page === "dash" && bookImportMessage &&
    html`<p
      class=${bookImportError ? "err book-import-status" : importingBooks ? "mut book-import-status" : "ok book-import-status"}
      role=${bookImportError ? "alert" : "status"}
    >${bookImportMessage}</p>`}
    ${msg && html`<div class="ok" style=${{ marginBottom: 10 }}>${msg}</div>`}
    ${body}
    ${editingBook &&
    ReactDOM.createPortal(
    html`<div class="ov admin-book-detail-overlay" onClick=${closeBookEditor}>
      <section
        class="admin-book-detail-modal admin-book-edit-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="admin-book-edit-title"
        onClick=${(e) => e.stopPropagation()}
        onKeyDown=${(e) => e.key === "Escape" && closeBookEditor()}
      >
        <div class="admin-book-detail-heading">
          <div>
            <span class="admin-book-eyebrow">EDIT CATALOG RECORD</span>
            <h2 id="admin-book-edit-title">${editingBook.title}</h2>
          </div>
          <button class="x admin-book-detail-close" aria-label="Close edit form" disabled=${savingBook} onClick=${closeBookEditor}>×</button>
        </div>
        <div class="admin-book-detail-content">
          <div class="admin-book-detail-cover">
            <${BookCover} src=${editingBook.cover} title=${editingBook.title} />
          </div>
          <div class="admin-book-edit-content">
            <p class="admin-book-detail-author">by ${editingBook.author}</p>
            <p class="admin-book-detail-description">Update the catalog details and availability for this title.</p>
            <div class="admin-book-detail-stats admin-book-edit-fields">
              <div>
                <label for=${"edit-book-title-" + editingBook.id}>Book title</label>
                <input id=${"edit-book-title-" + editingBook.id} value=${editBookTitle} onInput=${(e) => setEditBookTitle(e.target.value)} />
              </div>
              <div>
                <label for=${"edit-book-author-" + editingBook.id}>Author</label>
                <input id=${"edit-book-author-" + editingBook.id} value=${editBookAuthor} onInput=${(e) => setEditBookAuthor(e.target.value)} />
              </div>
              <div>
                <label for=${"edit-book-category-" + editingBook.id}>Category</label>
                <input id=${"edit-book-category-" + editingBook.id} value=${editBookCategory} onInput=${(e) => setEditBookCategory(e.target.value)} />
              </div>
              <div>
                <label for=${"edit-book-available-" + editingBook.id}>Available copies</label>
                <input id=${"edit-book-available-" + editingBook.id} type="number" min="0" step="1" value=${editBookAvailable} onInput=${(e) => setEditBookAvailable(e.target.value)} />
              </div>
              <div>
                <label for=${"edit-book-total-" + editingBook.id}>Total copies</label>
                <input id=${"edit-book-total-" + editingBook.id} type="number" min="1" step="1" value=${editBookTotal} onInput=${(e) => setEditBookTotal(e.target.value)} />
              </div>
              <div>
                <label for=${"edit-book-fine-" + editingBook.id}>Fine per day (₹)</label>
                <input id=${"edit-book-fine-" + editingBook.id} type="number" min="0" value=${editBookFine} onInput=${(e) => setEditBookFine(e.target.value)} />
              </div>
              <div>
                <label for=${"edit-book-end-date-" + editingBook.id}>Available until</label>
                <input id=${"edit-book-end-date-" + editingBook.id} type="date" value=${editBookEndDate} onInput=${(e) => setEditBookEndDate(e.target.value)} />
              </div>
            </div>
            ${editBookMessage && html`<p class="err" role="alert">${editBookMessage}</p>`}
          </div>
        </div>
        <div class="admin-book-detail-footer">
          <span>BOOK ID · ${editingBook.id}</span>
          <div class="admin-book-detail-actions">
            <button class="btn alt" type="button" disabled=${savingBook} onClick=${closeBookEditor}>Cancel</button>
            <button class="btn" type="button" disabled=${savingBook} onClick=${saveBookEdits}>Save changes</button>
          </div>
        </div>
      </section>
    </div>`,
    document.body,
    )}
    ${acc &&
    html`<div class="ov" onClick=${() => setAcc(null)}>
      <div class="modal" onClick=${(e) => e.stopPropagation()}>
        <div class="mh">
          <b>Accept issue request</b
          ><button class="x" onClick=${() => setAcc(null)}>×</button>
        </div>
        <h3 style=${{ margin: "10px 0 2px" }}>${acc.title}</h3>
        <div class="mut" style=${{ fontSize: 13 }}>
          Requested by ${acc.name} (${acc.roll})
        </div>
        <div class="mut" style=${{ fontSize: 13 }}>
          Copies currently available: ${accBook ? cp(accBook) : 0}
        </div>
        <label>No. of Copies to be Added</label
        ><input
          type="number"
          min="1"
          placeholder="e.g. 3"
          value=${addN}
          onInput=${(e) => setAddN(e.target.value)}
        />
        <label>End Date</label
        ><input
          type="date"
          min=${today()}
          value=${addEnd}
          onInput=${(e) => setAddEnd(e.target.value)}
        />
        ${aerr && html`<div class="err">${aerr}</div>`}
        <div class="foot" style=${{ gap: 8 }}>
          <button class="btn alt" onClick=${() => setAcc(null)}>Cancel</button
          ><button class="btn" onClick=${submitAccept}>Submit</button>
        </div>
      </div>
    </div>`}
    ${selectedBook &&
    ReactDOM.createPortal(
    html`<div class="ov admin-book-detail-overlay" onClick=${() => setSelectedBookId(null)}>
      <section
        class="admin-book-detail-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="admin-book-detail-title"
        onClick=${(e) => e.stopPropagation()}
        onKeyDown=${(e) => e.key === "Escape" && setSelectedBookId(null)}
      >
        <div class="admin-book-detail-heading">
          <div>
            <span class="admin-book-eyebrow">CATALOG RECORD</span>
            <h2 id="admin-book-detail-title">${selectedBook.title}</h2>
          </div>
          <button class="x admin-book-detail-close" aria-label="Close book details" onClick=${() => setSelectedBookId(null)}>×</button>
        </div>
        <div class="admin-book-detail-content">
          <div class="admin-book-detail-cover">
            <${BookCover} src=${selectedBook.cover} title=${selectedBook.title} />
          </div>
          <div class="admin-book-detail-info">
            <p class="admin-book-detail-author">by ${selectedBook.author}</p>
            <p class="admin-book-detail-description">Explore the catalog record and availability for this title.</p>
            <div class="admin-book-detail-stats">
              <div><span>Category</span><strong>${selectedBook.cat || "Uncategorized"}</strong></div>
              <div><span>Copies available</span><strong>${cp(selectedBook)} / ${tot(selectedBook, bookings)}</strong></div>
              <div><span>Fine per day</span><strong>₹${selectedBook.fine || 0}</strong></div>
              <div><span>Status</span><strong>${selectedBook.by ? "Currently issued" : "Available"}</strong></div>
              <div><span>Digital edition</span><strong>${selectedBook.pdfId ? "Available" : "Not uploaded"}</strong></div>
              ${selectedBook.endDate && html`<div><span>Available until</span><strong>${fd(selectedBook.endDate)}</strong></div>`}
            </div>
          </div>
        </div>
        <div class="admin-book-detail-footer">
          <span>BOOK ID · ${selectedBook.id}</span>
          <div class="admin-book-detail-actions">
            <button
              class="btn alt"
              onClick=${() => {
                openBookEditor(selectedBook);
                setSelectedBookId(null);
              }}
            >Edit information</button>
            <button class="btn alt" onClick=${() => setSelectedBookId(null)}>Close details</button>
          </div>
        </div>
      </section>
    </div>`,
    document.body,
    )}
    ${addingBook &&
    ReactDOM.createPortal(
      html`<div class="book-feedback-overlay" role="status" aria-live="polite">
        <div class="book-feedback-card">
          <span class="spinner-arc spinner-arc-large" aria-hidden="true"></span>
          <b>Adding book...</b>
        </div>
      </div>`,
      document.body,
    )}
    ${bookAdded &&
    ReactDOM.createPortal(
      html`<div class="book-feedback-overlay" role="status" aria-live="polite">
        <div class="book-feedback-card book-feedback-success">
          <span class="book-success-icon" aria-hidden="true">✓</span>
          <b>Book added successfully!</b>
        </div>
      </div>`,
      document.body,
    )}
    ${savingBook &&
    ReactDOM.createPortal(
      html`<div class="book-feedback-overlay admin-book-saving-overlay" role="status" aria-live="polite">
        <div class="book-feedback-card admin-book-saving-card">
          <b>Saving...</b>
          <div class="admin-book-saving-progress" aria-hidden="true">
            <span></span>
          </div>
        </div>
      </div>`,
      document.body,
    )}
  </div>`;
}

function getNotes(user, issues, fines, books, bookings) {
  const td = today(),
    out = [];
  const add = (x, source) => {
    if (!x.due || x.due > td) return;
    const late = x.due < td;
    out.push({
      id: source + ":" + String(x.id ?? x.bookId ?? x.title),
      ic: "📚",
      urgent: 1,
      tx:
        'Return "' +
        x.title +
        '" — ' +
        (late ? "it was due on " + fd(x.due) : "0 days left, due today"),
    });
  };
  bookings.filter((x) => x.roll === user.roll).forEach((x) => add(x, "booking"));
  issues.filter((x) => x.roll === user.roll && x.accepted).forEach((x) => add(x, "issue"));
  return out;
}

function Panel({ title, onClose, children, className = "", overlayClassName = "" }) {
  return html`<div class=${"ov " + overlayClassName} onClick=${onClose}>
    <div class=${"modal " + className} onClick=${(e) => e.stopPropagation()}>
      <div class="mh">
        <b>${title}</b><button class="x" onClick=${onClose}>×</button>
      </div>
      <div style=${{ marginTop: 12 }}>${children}</div>
    </div>
  </div>`;
}

function NotifBody({ notes, onDismiss }) {
  return notes.length
    ? html`<div>
        ${notes.map(
          (n) =>
            html`<div class="li" key=${n.id}>
              <span style=${{ display: "flex", gap: 10, alignItems: "center" }}
                ><span class="ic">${n.ic}</span><span>${n.tx}</span></span
              >
              <button
                type="button"
                class="notification-dismiss"
                aria-label=${"Dismiss notification: " + n.tx}
                title="Dismiss notification"
                onClick=${() => onDismiss(n.id)}
              >×</button>
            </div>`,
        )}
      </div>`
    : html`<p class="mut">No notifications right now.</p>`;
}

function ViewBody({ user, users, books, bookings, issues, fines, onClose }) {
  const [activityChartType, setActivityChartType] = useState("bar");
  const [activityXAxisLabel, setActivityXAxisLabel] = useState("Library metrics");
  const [activityYAxisLabel, setActivityYAxisLabel] = useState("Count");
  const admin = user.role === "admin";
  const unpaid = fines.filter((f) => !f.paid && (admin || f.roll === user.roll));
  const owed = unpaid.reduce((s, f) => s + Number(f.amount || 0), 0);
  const paidFines = fines.filter((f) => f.paid).reduce((sum, fine) => sum + Number(fine.amount || 0), 0);
  const mine = books.filter((b) => b.by === user.roll);
  const totalBookCount = books.length;
  const availableBookCount = books.filter((book) => Number(cp(book)) > 0).length;
  const issuedBookCount = books.filter(
    (book) => Number(tot(book, bookings)) > Number(cp(book)),
  ).length;
  const totalStudentCount = users.filter((u) => u.role !== "admin").length;
  const pendingRequestCount = issues.filter((issue) => !issue.accepted).length;
  const activity = [
    ["Total books", totalBookCount],
    ["Students", totalStudentCount],
    ["Issued books", issuedBookCount],
    ["Pending requests", pendingRequestCount],
  ];
  const activityMax = Math.max(...activity.map(([, value]) => Number(value) || 0), 1);
  const chart = { width: 560, height: 330, left: 62, right: 540, top: 20, bottom: 258 };
  const chartPoints = activity.map(([label, value], index) => ({
    label,
    value: Number(value) || 0,
    x: chart.left + ((index + 0.5) * (chart.right - chart.left)) / activity.length,
    y: chart.bottom - ((Number(value) || 0) / activityMax) * (chart.bottom - chart.top),
  }));
  const chartLine = chartPoints.map((point) => `${point.x},${point.y}`).join(" ");
  const chartTickCount = Math.min(5, activityMax + 1);
  const chartTicks = Array.from({ length: chartTickCount }, (_, index) => ({
    value: chartTickCount === activityMax + 1
      ? activityMax - index
      : Math.round((activityMax * (chartTickCount - 1 - index)) / (chartTickCount - 1)),
    y: chart.top + ((chart.bottom - chart.top) * index) / (chartTickCount - 1),
  }));
  const fineTotal = owed + paidFines;
  const tiles = [
    ["📚", books.length, "Books in catalog"],
    ["✅", books.filter((b) => cp(b) > 0).length, "Available now"],
    ["📖", mine.length + issues.filter((x) => x.roll === user.roll && x.accepted).length, "Borrowed by me"],
    ["💳", "₹" + owed, "My unpaid fines"],
  ];
  return html`<div class=${admin ? "admin-analytics-content" : ""}>
    ${admin &&
    html`<p class="admin-book-detail-description">
      Live library activity and fine collection at a glance.
    </p>`}
    ${admin
      ? html`<div class="analytics-charts">
          <section class="analytics-chart" aria-labelledby="analytics-activity-title">
            <div class="analytics-chart-heading">
              <h3 id="analytics-activity-title">Library activity</h3>
              <label class="analytics-chart-type">
                <span>Graph type</span>
                <select
                  aria-label="Select library activity graph type"
                  value=${activityChartType}
                  onChange=${(event) => setActivityChartType(event.target.value)}
                >
                  <option value="bar">Bar</option>
                  <option value="line">Line</option>
                  <option value="area">Area</option>
                </select>
              </label>
            </div>
            <div class="analytics-axis-controls">
              <label>
                <span>Select X-axis label</span>
                <select
                  value=${activityXAxisLabel}
                  onChange=${(event) => setActivityXAxisLabel(event.target.value)}
                  aria-label="X-axis label"
                >
                  <option value="Library metrics">Library metrics</option>
                  <option value="Activity categories">Activity categories</option>
                  <option value="Books, students & requests">Books, students & requests</option>
                </select>
              </label>
              <label>
                <span>Select Y-axis label</span>
                <select
                  value=${activityYAxisLabel}
                  onChange=${(event) => setActivityYAxisLabel(event.target.value)}
                  aria-label="Y-axis label"
                >
                  <option value="Count">Count</option>
                  <option value="Number of records">Number of records</option>
                  <option value="Quantity">Quantity</option>
                </select>
              </label>
            </div>
            <div class="analytics-plot-wrap">
              <svg
                class=${"analytics-plot analytics-plot-" + activityChartType}
                viewBox=${`0 0 ${chart.width} ${chart.height}`}
                role="img"
                aria-label=${`${activityChartType} chart of library activity`}
              >
                <title>Library activity ${activityChartType} chart</title>
                <desc>${activity.map(([label, value]) => `${label}: ${value}`).join(", ")}</desc>
                <defs>
                  <linearGradient id="analyticsBarGradient" x1="0" x2="0" y1="0" y2="1">
                    <stop offset="0%" stop-color="#63e3ff"></stop>
                    <stop offset="100%" stop-color="#24a9d2"></stop>
                  </linearGradient>
                </defs>
                ${chartTicks.map((tick) => html`<g class="analytics-gridline" key=${"tick-" + tick.y}>
                  <line x1=${chart.left} y1=${tick.y} x2=${chart.right} y2=${tick.y}></line>
                  <text x=${chart.left - 10} y=${tick.y + 4} text-anchor="end">${tick.value}</text>
                </g>`)}
                <line class="analytics-axis-line" x1=${chart.left} y1=${chart.top} x2=${chart.left} y2=${chart.bottom}></line>
                <line class="analytics-axis-line" x1=${chart.left} y1=${chart.bottom} x2=${chart.right} y2=${chart.bottom}></line>
                ${activityChartType === "bar" &&
                chartPoints.map((point, index) => html`<g key=${point.label}>
                  <rect
                    class=${"analytics-bar-mark analytics-bar-mark-" + index}
                    x=${point.x - 26}
                    y=${point.y}
                    width="52"
                    height=${Math.max(0, chart.bottom - point.y)}
                    rx="7"
                  >
                    <title>${point.label}: ${point.value}</title>
                  </rect>
                  <text class="analytics-point-value" x=${point.x} y=${Math.max(chart.top + 13, point.y - 8)} text-anchor="middle">${point.value}</text>
                </g>`)}
                ${activityChartType === "area" &&
                html`<polygon class="analytics-area-fill" points=${chartPoints.map((point) => `${point.x},${point.y}`).join(" ") + ` ${chartPoints[chartPoints.length - 1].x},${chart.bottom} ${chartPoints[0].x},${chart.bottom}`}></polygon>`}
                ${activityChartType !== "bar" &&
                html`<polyline class="analytics-line-mark" points=${chartLine}></polyline>`}
                ${activityChartType !== "bar" &&
                chartPoints.map((point) => html`<g key=${point.label}>
                  <circle class="analytics-point-mark" cx=${point.x} cy=${point.y} r="5">
                    <title>${point.label}: ${point.value}</title>
                  </circle>
                  <text class="analytics-point-value" x=${point.x} y=${Math.max(chart.top + 13, point.y - 10)} text-anchor="middle">${point.value}</text>
                </g>`)}
                ${chartPoints.map((point) => html`<text class="analytics-x-tick" key=${"label-" + point.label} x=${point.x} y=${chart.bottom + 22} text-anchor="middle">${point.label}</text>`)}
                <text class="analytics-axis-title" x=${(chart.left + chart.right) / 2} y=${chart.height - 8} text-anchor="middle">${activityXAxisLabel || " "}</text>
                <text class="analytics-axis-title" transform=${`translate(17 ${(chart.top + chart.bottom) / 2}) rotate(-90)`} text-anchor="middle">${activityYAxisLabel || " "}</text>
              </svg>
            </div>
          </section>
          <section class="analytics-chart" aria-labelledby="analytics-fines-title">
            <h3 id="analytics-fines-title">Fine collection</h3>
            ${fineTotal > 0
              ? html`<div
                  class="analytics-fine-chart"
                  role="img"
                  aria-label=${`Paid fines ₹${paidFines}; unpaid fines ₹${owed}`}
                >
                  <div
                    class="analytics-fine-paid"
                    style=${{ width: `${(paidFines / fineTotal) * 100}%` }}
                  ></div>
                  <div
                    class="analytics-fine-unpaid"
                    style=${{ width: `${(owed / fineTotal) * 100}%` }}
                  ></div>
                </div>`
              : html`<p class="analytics-no-data">No fine records to chart.</p>`}
            <div class="analytics-fine-legend">
              <span><i class="analytics-legend-paid"></i>Paid <b>₹${paidFines}</b></span>
              <span><i class="analytics-legend-unpaid"></i>Unpaid <b>₹${owed}</b></span>
            </div>
            <p class="analytics-fine-total">Total fines <b>₹${fineTotal}</b></p>
            <div class="analytics-book-collection">
              <h4>Library Collection</h4>
              <div class="analytics-book-stats">
                <div class="analytics-book-stat analytics-book-stat-total">
                  <span>Total books</span>
                  <strong>${totalBookCount}</strong>
                </div>
                <div class="analytics-book-stat">
                  <span>Available books</span>
                  <strong>${availableBookCount}</strong>
                </div>
                <div class="analytics-book-stat">
                  <span>Issued books</span>
                  <strong>${issuedBookCount}</strong>
                </div>
                <div class="analytics-book-stat">
                  <span>Total students</span>
                  <strong>${totalStudentCount}</strong>
                </div>
                <div class="analytics-book-stat">
                  <span>Pending requests</span>
                  <strong>${pendingRequestCount}</strong>
                </div>
              </div>
            </div>
          </section>
        </div>`
      : html`<div class="vgrid">
          ${tiles.map(
            (x) =>
              html`<div class="vt" key=${x[2]}>
                <span>${x[0]}</span><b>${x[1]}</b><small>${x[2]}</small>
              </div>`,
          )}
        </div>`}
    ${!admin &&
    html`<div style=${{ marginTop: 14 }}>
      <b style=${{ fontSize: 13 }}>My borrowed books</b>
      ${mine.length
        ? mine.map((b) => html`<div class="li" key=${b.id}>${b.title}</div>`)
        : html`<p class="mut" style=${{ fontSize: 13 }}>No borrowed books yet.</p>`}
    </div>`}
    ${admin &&
    html`<div class="admin-book-detail-footer">
      <span>LIVE LIBRARY OVERVIEW</span>
      <button class="btn alt" onClick=${onClose}>Close Analytics</button>
    </div>`}
  </div>`;
}

function MainPageSkeleton() {
  return html`<div class="main-skeleton" role="status" aria-label="Loading your library">
    <div class="main-skeleton-nav">
      <div class="main-skeleton-brand">
        <div class="startup-shimmer startup-logo"></div>
        <div class="startup-shimmer startup-brand-name"></div>
      </div>
      <div class="main-skeleton-actions">
        <div class="startup-shimmer main-skeleton-chip"></div>
        <div class="startup-shimmer main-skeleton-profile"></div>
      </div>
    </div>
    <div class="main-skeleton-content">
      <div class="main-skeleton-hero">
        <div class="main-skeleton-copy">
          <div class="startup-shimmer main-skeleton-eyebrow"></div>
          <div class="main-skeleton-title">
            <div class="startup-shimmer"></div>
            <div class="startup-shimmer"></div>
            <div class="startup-shimmer"></div>
          </div>
          <div class="main-skeleton-description">
            <div class="startup-shimmer"></div>
            <div class="startup-shimmer"></div>
          </div>
          <div class="main-skeleton-stats">
            ${[0, 1, 2].map(
              (item) => html`<div class="startup-shimmer main-skeleton-stat" key=${item}></div>`,
            )}
          </div>
        </div>
        <div class="startup-shimmer main-skeleton-panel">
          <div class="startup-shimmer main-skeleton-panel-line"></div>
          <div class="startup-shimmer main-skeleton-panel-feature"></div>
          <div class="startup-shimmer main-skeleton-panel-line short"></div>
        </div>
      </div>
      <div class="main-skeleton-cards">
        ${[0, 1, 2].map(
          (item) =>
            html`<div class="main-skeleton-card" key=${item}>
              <div class="startup-shimmer main-skeleton-card-icon"></div>
              <div class="startup-shimmer main-skeleton-card-title"></div>
              <div class="startup-shimmer main-skeleton-card-line"></div>
              <div class="startup-shimmer main-skeleton-card-line short"></div>
            </div>`,
        )}
      </div>
    </div>
  </div>`;
}

function App() {
  const [users, setUsers] = useState([]),
    [books, setBooks] = useState(SEED),
    [me, setMe] = useState(null),
    [pref, setPref] = useState({ lang: "en", theme: "dark" });
  const [starting, setStarting] = useState(true);
  const [pageLoading, setPageLoading] = useState(false);
  const [view, setView] = useState("home"),
    [open, setOpen] = useState(false),
    [feat, setFeat] = useState(0),
    [adm, setAdm] = useState("dash"),
    [pan, setPan] = useState(null);
  const [fines, setFines] = useState([]),
    [bookings, setBookings] = useState([]),
    [issues, setIssues] = useState([]),
    [history, setHistory] = useState([]),
    [paymentRequests, setPaymentRequests] = useState([]),
    [storage, setStorage] = useState({}),
    [hydrated, setHydrated] = useState(false),
    [loadError, setLoadError] = useState(""),
    [saveError, setSaveError] = useState("");
  const saveChain = useRef(Promise.resolve());
  const versionRef = useRef(0), // version of the server data this screen is based on
    syncedRef = useRef(""), // the data last loaded from, or sent to, the server
    epochRef = useRef(0); // changes whenever the screen is refreshed from the server
  useEffect(() => {
    const timer = window.setTimeout(() => setStarting(false), 750);
    return () => window.clearTimeout(timer);
  }, []);
  const applyState = (state) => {
    const next = {
      users: state.users || [],
      books: state.books || SEED,
      fines: state.fines || [],
      bookings: state.bookings || [],
      issues: state.issues || [],
      history: state.history || [],
      preferences: normPref(state.preferences),
      storage: state.storage || {},
    };
    epochRef.current += 1;
    versionRef.current = state.version || 0;
    syncedRef.current = JSON.stringify(next);
    setUsers(next.users);
    setBooks(next.books);
    setFines(next.fines);
    setBookings(next.bookings);
    setIssues(next.issues);
    setHistory(next.history);
    setPaymentRequests(state.paymentRequests || []);
    setPref(next.preferences);
    setStorage(next.storage);
    setHydrated(true);
  };
  useEffect(() => {
    const savedRoll = getAuthRoll();
    if (!savedRoll) {
      clearAuthToken();
      return;
    }
    let active = true;
    setPageLoading(true);
    request("/state")
      .then((state) => {
        if (!active) return;
        const restoredUser = (state.users || []).find(
          (candidate) => String(candidate.roll).toLowerCase() === String(savedRoll).toLowerCase(),
        );
        if (!restoredUser) {
          clearAuthToken();
          return;
        }
        applyState(state);
        setMe(restoredUser.roll);
        setView("home");
      })
      .catch((error) => {
        if (active) setLoadError("Could not restore your session: " + error.message);
      })
      .finally(() => {
        if (active) setPageLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);
  const user = users.find((u) => u.roll === me);
  // Forget the login token once the last save (e.g. the "Logged out" entry) has gone out.
  const signOut = () => setTimeout(() => saveChain.current.then(clearAuthToken), 150);
  useEffect(() => {
    document.documentElement.dataset.theme = pref.theme;
    document.documentElement.lang = pref.lang;
  }, [pref]);
  useEffect(() => {
    if (!hydrated) return;
    const payload = { users, books, fines, bookings, issues, history, preferences: pref, storage };
    const body = JSON.stringify(payload);
    if (body === syncedRef.current) return; // nothing changed since the last load or save
    syncedRef.current = body;
    const epoch = epochRef.current;
    // Saves are queued so an older snapshot can never arrive after a newer one.
    saveChain.current = saveChain.current.then(() => {
      if (epoch !== epochRef.current) return; // the screen was refreshed; this snapshot is stale
      return request("/state", { method: "PUT", body: JSON.stringify({ ...payload, version: versionRef.current }) }).then(
        (res) => {
          versionRef.current = res.version;
          setSaveError("");
        },
        (e) =>
          e.status === 409
            ? // Someone else saved first: show their data instead of overwriting it.
              request("/state").then(applyState).then(
                () => setSaveError(e.message),
                () => setSaveError(e.message),
              )
            : setSaveError("Your latest changes could not be saved: " + (e.message || "unknown error")),
      );
    });
  }, [hydrated, users, books, fines, bookings, issues, history, pref, storage]);
  useEffect(() => {
    if (user?.role !== "admin" || view !== "adm") return;
    let active = true;
    let refreshing = false;
    const refresh = async () => {
      if (refreshing) return;
      refreshing = true;
      const pendingSave = saveChain.current;
      const currentSnapshot = syncedRef.current;
      try {
        await pendingSave;
        const state = await request("/state");
        if (!active || saveChain.current !== pendingSave || syncedRef.current !== currentSnapshot) return;
        applyState(state);
        setSaveError("");
      } catch (error) {
        if (active) setSaveError("Could not refresh library data: " + error.message);
      } finally {
        refreshing = false;
      }
    };
    refresh();
    const interval = window.setInterval(refresh, 10000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [view, adm, user && user.role]);
  const t = T[pref.lang];
  const log = (by, actor, text, data) =>
    setHistory((h) =>
      [
        {
          id: Date.now() + Math.random(),
          at: new Date().toISOString(),
          by,
          actor,
          text,
          data: data || {},
        },
        ...h,
      ].slice(0, 500),
    );
  if (loadError)
    return html`<div class="auth">
      <div class="box">
        <h2>Cannot load the library</h2>
        <div class="err">${loadError}</div>
        <button class="btn" style=${{ width: "100%", marginTop: 18 }} onClick=${() => window.location.reload()}>
          Retry
        </button>
      </div>
    </div>`;
  if (pageLoading) return html`<${MainPageSkeleton} />`;
  if (starting)
    return html`<div class="auth startup-screen">
      <div class="box startup-box" role="status" aria-label="Loading Library Management System">
        <div class="startup-brand" aria-hidden="true">
          <div class="startup-shimmer startup-logo"></div>
          <div class="startup-shimmer startup-brand-name"></div>
        </div>
        <div class="startup-shimmer startup-title" aria-hidden="true"></div>
        <div class="startup-shimmer startup-subtitle" aria-hidden="true"></div>
        <div class="startup-shimmer startup-label" aria-hidden="true"></div>
        <div class="startup-shimmer startup-input" aria-hidden="true"></div>
        <div class="startup-shimmer startup-label" aria-hidden="true"></div>
        <div class="startup-shimmer startup-input" aria-hidden="true"></div>
        <div class="startup-shimmer startup-button" aria-hidden="true"></div>
      </div>
    </div>`;
  if (!hydrated || !user)
    return html`<${Auth}
      onLogin=${async (u) => {
        const loadingStartedAt = Date.now();
        setPageLoading(true);
        try {
          applyState(await request("/state"));
          setMe(u.roll);
          setView("home");
          const remainingLoadingTime = 500 - (Date.now() - loadingStartedAt);
          if (remainingLoadingTime > 0)
            await new Promise((resolve) => window.setTimeout(resolve, remainingLoadingTime));
        } catch (error) {
          setLoadError("Could not load the library: " + error.message);
        } finally {
          setPageLoading(false);
        }
      }}
    />`;
  const notificationDismissals =
    storage.notificationDismissals &&
    typeof storage.notificationDismissals === "object" &&
    !Array.isArray(storage.notificationDismissals)
      ? storage.notificationDismissals
      : {};
  const dismissedNotifications = Array.isArray(notificationDismissals[user.roll])
    ? notificationDismissals[user.roll]
    : [];
  const notes = getNotes(user, issues, fines, books, bookings).filter(
    (note) => !dismissedNotifications.includes(note.id),
  );
  const urgent = notes.filter((n) => n.urgent).length;
  const dismissNotification = (id) => {
    setStorage((current) => {
      const currentDismissals =
        current.notificationDismissals &&
        typeof current.notificationDismissals === "object" &&
        !Array.isArray(current.notificationDismissals)
          ? current.notificationDismissals
          : {};
      const userDismissals = Array.isArray(currentDismissals[user.roll])
        ? currentDismissals[user.roll]
        : [];
      if (userDismissals.includes(id)) return current;
      return {
        ...current,
        notificationDismissals: {
          ...currentDismissals,
          [user.roll]: [...userDismissals, id],
        },
      };
    });
  };
  const go = (id) => {
    setView("home");
    setTimeout(() => {
      const el = document.getElementById(id);
      el && el.scrollIntoView({ behavior: "smooth" });
    }, 30);
  };
  const refreshState = async () => {
    await saveChain.current;
    const state = await request("/state");
    applyState(state);
    return state;
  };
  return html`<div>
    ${saveError &&
    html`<div
      class="err"
      role="alert"
      style=${{ position: "fixed", left: 12, right: 12, bottom: 12, zIndex: 1000, textAlign: "center" }}
    >
      ${saveError}
    </div>`}
    <nav>
      <div class="brand">
        <div class="logo">📚</div>
        <div>
          Library
          <div class="mut" style=${{ fontSize: 9 }}>Management System</div>
        </div>
      </div>
      <div class="links">
        <a class="home-nav-link" onClick=${() => go("home")}>${t.home}</a>
      </div>
      <div style=${{ display: "flex", alignItems: "center", gap: 10 }}>
        ${user.role === "admin"
          ? html`<button
              class="bell"
              title="Issue requests"
              onClick=${() => {
                setAdm("issue");
                setView("adm");
                window.scrollTo(0, 0);
              }}
            >
              🔔${issues.filter((x) => !x.accepted).length > 0 &&
              html`<span class="badge"
                >${issues.filter((x) => !x.accepted).length > 99
                  ? "99+"
                  : issues.filter((x) => !x.accepted).length}</span
              >`}
            </button>`
          : html`<button
              class="bell"
              title="Notifications"
              onClick=${() => setPan("notif")}
            >
              🔔${urgent > 0 && html`<span class="badge">${urgent}</span>`}
            </button>`}
        ${user.role === "admin" &&
        html`<button
          class="bell"
          type="button"
          title="Payment Settings"
          aria-label="Payment Settings"
          onClick=${() => {
            setAdm("settings");
            setView("adm");
            window.scrollTo(0, 0);
          }}
        >💳</button>`}
        <button
          class="bell"
          title=${user.role === "admin" ? "Quick view" : "Library analytics"}
          onClick=${() => {
            if (user.role === "admin") setPan("view");
            else {
              setFeat(5);
              setView("feat");
              window.scrollTo(0, 0);
            }
          }}
        >
          👁️
        </button>
        <button class="pbtn" onClick=${() => setOpen(true)}>
          <${Avatar} u=${user} />${t.my}
        </button>
      </div>
    </nav>
    ${view === "home"
      ? html`<${Home}
          t=${t}
          user=${user}
          storage=${storage}
          setStorage=${setStorage}
          onExplore=${(i) => {
            if (user.role === "admin") {
              setAdm(i);
              setView("adm");
            } else {
              setFeat(i);
              setView("feat");
            }
            window.scrollTo(0, 0);
          }}
        />`
      : view === "feat"
        ? html`<${Feature}
            i=${feat}
            user=${user}
            users=${users}
            books=${books}
            setBooks=${setBooks}
            log=${log}
            fines=${fines}
            bookings=${bookings}
            setBookings=${setBookings}
            issues=${issues}
            setIssues=${setIssues}
            storage=${storage}
            setStorage=${setStorage}
            onRefreshState=${refreshState}
            onBack=${() => setView("home")}
          />`
        : view === "adm" && user.role === "admin"
          ? html`<${AdminDash}
              key=${adm}
              page=${adm}
              user=${user}
              users=${users}
              books=${books}
              setBooks=${setBooks}
              setUsers=${setUsers}
              fines=${fines}
              setFines=${setFines}
              log=${log}
              history=${history}
              paymentRequests=${paymentRequests}
              setPaymentRequests=${setPaymentRequests}
              setHistory=${setHistory}
              bookings=${bookings}
              setBookings=${setBookings}
              issues=${issues}
              setIssues=${setIssues}
              storage=${storage}
              setStorage=${setStorage}
              onStateVersion=${(version) => {
                versionRef.current = version;
              }}
              onBack=${() => setView("home")}
            />`
          : html`<${Dashboard}
              user=${user}
              users=${users}
              books=${books}
              setBooks=${setBooks}
              log=${log}
              onBack=${() => setView("home")}
            />`}
    ${pan === "notif" &&
    html`<${Panel} title="Notifications" onClose=${() => setPan(null)}
      ><${NotifBody} notes=${notes} onDismiss=${dismissNotification}
    /></${Panel}>`}
    ${pan === "view" &&
    html`<${Panel}
      title="Library Analytics"
      className="admin-book-detail-modal admin-analytics-modal"
      overlayClassName="admin-book-detail-overlay"
      onClose=${() => setPan(null)}
      ><${ViewBody}
        user=${user}
        users=${users}
        books=${books}
        bookings=${bookings}
        issues=${issues}
        fines=${fines}
        onClose=${() => setPan(null)}
    /></${Panel}>`}
    ${user.role !== "admin" &&
    (!user.email || !user.year || !user.dept) &&
    html`<${ProfileSetup}
      user=${user}
      users=${users}
      onSave=${(p) => {
        setUsers(users.map((u) => (u.roll === me ? { ...u, ...p } : u)));
        log(user.role, user.name, "Completed profile", { roll: user.roll, email: p.email });
      }}
      onLogout=${() => {
        log(user.role, user.name, "Logged out", { roll: user.roll, email: user.email });
        setOpen(false);
        setMe(null);
        signOut();
      }}
    />`}
    ${open &&
    html`<${ProfileModal}
      user=${user}
      users=${users}
      pref=${pref}
      update=${(p, pwChanged) => {
        setUsers(users.map((u) => (u.roll === me ? { ...u, ...p } : u)));
        log(
          user.role,
          user.name,
          "Updated profile" +
            (pwChanged ? " (password changed)" : "") +
            (p.pic !== user.pic ? " (profile picture changed)" : ""),
          { roll: user.roll, email: p.email || user.email },
        );
      }}
      onClose=${() => setOpen(false)}
      onLogout=${() => {
        log(user.role, user.name, "Logged out", {
          roll: user.roll,
          email: user.email,
        });
        setOpen(false);
        setMe(null);
        signOut();
      }}
    />`}
  </div>`;
}
ReactDOM.createRoot(document.getElementById("root")).render(html`<${App} />`);
