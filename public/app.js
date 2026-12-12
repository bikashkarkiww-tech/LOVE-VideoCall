
const API = window.location.origin;

let token = localStorage.getItem("love_token");
let currentUser = null;
let activeUser = null;
let activeConversation = null;
let users = [];
let socket = null;
let isRegister = false;

const $ = id => document.getElementById(id);

async function api(path, options = {}) {
  const response = await fetch(API + path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(options.headers || {})
    }
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.error || "Something went wrong");
  }

  return data;
}

function showMessage(message, success = false) {
  $("authMessage").textContent = message;
  $("authMessage").style.color = success ? "#22c55e" : "#ff477e";
}

function setAuthMode(register) {
  isRegister = register;

  $("loginTab").classList.toggle("active", !register);
  $("registerTab").classList.toggle("active", register);

  $("displayName").hidden = !register;
  $("displayName").required = register;
  $("authButton").textContent = register ? "Create Account" : "Login";

  showMessage("");
}

$("loginTab").addEventListener("click", () => setAuthMode(false));
$("registerTab").addEventListener("click", () => setAuthMode(true));

$("authForm").addEventListener("submit", async event => {
  event.preventDefault();

  const username = $("username").value.trim();
  const password = $("password").value;

  const payload = { username, password };

  if (isRegister) {
    payload.display_name = $("displayName").value.trim();
  }

  $("authButton").disabled = true;
  $("authButton").textContent = "Please wait...";

  try {
    const result = await api(
      isRegister ? "/api/register" : "/api/login",
      {
        method: "POST",
        body: JSON.stringify(payload)
      }
    );

    token = result.token;
    currentUser = result.user;

    localStorage.setItem("love_token", token);

    await openMessenger();
  } catch (error) {
    showMessage(error.message);
  } finally {
    $("authButton").disabled = false;
    $("authButton").textContent = isRegister ? "Create Account" : "Login";
  }
});

// LAST SEEN FORMAT
function formatLastSeen(value) {
  if (!value) return "Offline";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return "Offline";

  return "Last seen " + date.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

// UPDATE USER STATUS
function updateUserStatus(userId, online, lastSeen = null) {
  const user = users.find(item => item.id === userId);

  if (!user) return;

  user.is_online = online;

  if (lastSeen) {
    user.last_seen = lastSeen;
  }

  if (activeUser && activeUser.id === userId) {
    activeUser.is_online = online;

    if (lastSeen) {
      activeUser.last_seen = lastSeen;
    }

    $("chatStatus").textContent = online
      ? "Online"
      : formatLastSeen(activeUser.last_seen);
  }

  renderUsers();
}

// OPEN MESSENGER
async function openMessenger() {
  $("authScreen").hidden = true;
  $("chatScreen").hidden = false;

  $("myName").textContent = currentUser.display_name;
  $("myAvatar").textContent =
    currentUser.display_name.charAt(0).toUpperCase();

  connectSocket();
  await loadUsers();
}

// SOCKET CONNECTION
function connectSocket() {
  if (socket) {
    socket.disconnect();
  }

  socket = io({
    autoConnect: false
  });

  socket.on("connect", () => {
    socket.emit("authenticate", token, result => {
      if (!result || !result.success) {
        console.error("Socket authentication failed");
        return;
      }

      if (activeConversation) {
        socket.emit("chat:join", activeConversation);
      }
    });
  });

  socket.on("chat:new-message", message => {
    if (
      activeConversation &&
      message.conversation_id === activeConversation
    ) {
      addMessage(message);
    }
  });

  socket.on("user-online", data => {
    updateUserStatus(data.userId, true);
  });

  socket.on("user-offline", data => {
    updateUserStatus(data.userId, false, data.last_seen);
  });

  socket.connect();
}

// LOAD USERS
async function loadUsers() {
  try {
    const result = await api("/api/users");
    users = result.users || [];
    renderUsers();
  } catch (error) {
    $("userList").textContent = error.message;
  }
}

// RENDER USERS
function renderUsers() {
  const list = $("userList");
  list.replaceChildren();

  if (!users.length) {
    const empty = document.createElement("p");
    empty.textContent = "No other users yet.";
    empty.style.cssText = "padding:18px;color:#929db2;font-size:13px";
    list.appendChild(empty);
    return;
  }

  users.forEach(user => {
    const item = document.createElement("div");
    item.className = "user-item";

    if (activeUser && activeUser.id === user.id) {
      item.classList.add("selected");
    }

    const avatar = document.createElement("div");
    avatar.className = "avatar";
    avatar.textContent = user.display_name.charAt(0).toUpperCase();

    const info = document.createElement("div");
    info.className = "user-info";

    const name = document.createElement("strong");
    name.textContent = user.display_name;

    const status = document.createElement("small");
    status.textContent = user.is_online
      ? "Online"
      : formatLastSeen(user.last_seen);

    info.append(name, status);

    const dot = document.createElement("span");
    dot.className = "online-dot" + (user.is_online ? " online" : "");

    item.append(avatar, info, dot);

    item.addEventListener("click", () => openChat(user));

    list.appendChild(item);
  });
}

// OPEN CHAT
async function openChat(user) {
  activeUser = user;
  activeConversation = null;

  $("welcomeScreen").hidden = true;
  $("conversation").hidden = false;

  $("chatName").textContent = user.display_name;
  $("chatAvatar").textContent =
    user.display_name.charAt(0).toUpperCase();

  $("chatStatus").textContent = user.is_online
    ? "Online"
    : formatLastSeen(user.last_seen);

  $("messages").replaceChildren();
  renderUsers();

  try {
    const result = await api(
      "/api/conversations/" + encodeURIComponent(user.username),
      { method: "POST" }
    );

    activeConversation = result.conversation_id;

    if (!socket || !socket.connected) {
      throw new Error("Connecting to chat server. Please try again.");
    }

    await new Promise((resolve, reject) => {
      socket.emit("chat:join", activeConversation, response => {
        if (response && response.success) {
          resolve();
        } else {
          reject(new Error(response?.error || "Could not join chat"));
        }
      });
    });

    const history = await api(
      "/api/messages/" + encodeURIComponent(activeConversation)
    );

    if (activeConversation !== result.conversation_id) return;

    $("messages").replaceChildren();

    (history.messages || []).forEach(addMessage);
    scrollMessages();

  } catch (error) {
    const notice = document.createElement("p");
    notice.textContent = error.message;
    notice.style.color = "#ff477e";
    $("messages").appendChild(notice);
  }
}

// ADD MESSAGE
function addMessage(message) {
  if (!message || message.conversation_id !== activeConversation) return;

  const container = $("messages");

  if (
    message.id &&
    container.querySelector(`[data-message-id="${CSS.escape(message.id)}"]`)
  ) {
    return;
  }

  const item = document.createElement("div");

  item.className = "message " +
    (message.sender_id === currentUser.id ? "mine" : "theirs");

  if (message.id) {
    item.dataset.messageId = message.id;
  }

  const content = document.createElement("div");
  content.textContent = message.message_text || "";

  const time = document.createElement("time");
  time.textContent = new Date(message.created_at).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit"
  });

  item.append(content, time);
  container.appendChild(item);

  scrollMessages();
}

// SCROLL MESSAGES
function scrollMessages() {
  const box = $("messages");
  box.scrollTop = box.scrollHeight;
}

// SEND MESSAGE

// SEND MESSAGE - INSTANT UI
$("messageForm").addEventListener("submit", event => {
  event.preventDefault();

  const messageText = $("messageInput").value.trim();
  const conversationId = activeConversation;

  if (!messageText || !conversationId) return;

  if (!socket || !socket.connected) {
    alert("Chat server is not connected.");
    return;
  }

  const button = $("messageForm").querySelector("button");

  const tempId =
    "pending-" + Date.now() + "-" +
    Math.random().toString(36).slice(2);

  // Show message immediately
  $("messageInput").value = "";

  addMessage({
    id: tempId,
    conversation_id: conversationId,
    sender_id: currentUser.id,
    message_text: messageText,
    created_at: new Date().toISOString()
  });

  button.disabled = true;

  socket.emit("chat:send", {
    conversationId,
    message_text: messageText
  }, result => {
    button.disabled = false;

    const pendingMessage = $("messages").querySelector(
      `[data-message-id="${CSS.escape(tempId)}"]`
    );

    if (!result || !result.success) {
      if (pendingMessage) {
        pendingMessage.classList.add("failed");
      }

      $("messageInput").value = messageText;
      alert(result?.error || "Message could not be sent.");
      return;
    }

    // Replace temporary message with saved message
    if (pendingMessage) {
      pendingMessage.remove();
    }

    addMessage(result.message);
  });
});


// LOGOUT
$("logoutButton").addEventListener("click", () => {
  localStorage.removeItem("love_token");
  token = null;

  if (socket) {
    socket.disconnect();
    socket = null;
  }

  currentUser = null;
  activeUser = null;
  activeConversation = null;

  $("chatScreen").hidden = true;
  $("authScreen").hidden = false;
  $("authForm").reset();

  setAuthMode(false);
});

// START APP
async function startApp() {
  if (!token) return;

  try {
    const result = await api("/api/me");
    currentUser = result.user;
    await openMessenger();
  } catch (error) {
    localStorage.removeItem("love_token");
    token = null;
  }
}

setAuthMode(false);
startApp();
