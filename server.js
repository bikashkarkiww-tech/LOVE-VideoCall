
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const { createClient } = require("@supabase/supabase-js");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);

app.use(express.json({ limit: "20kb" }));
app.use(express.static("public"));

const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

const JWT_SECRET = process.env.JWT_SECRET;

if (!process.env.SUPABASE_URL ||
    !process.env.SUPABASE_SECRET_KEY ||
    !JWT_SECRET) {
  throw new Error("Missing required environment variables");
}

// ===============================
// COMMON FUNCTIONS
// ===============================

const rooms = new Map();
const activeCalls = new Map();

function createToken(user) {
  return jwt.sign(
    { userId: user.id },
    JWT_SECRET,
    { expiresIn: "7d" }
  );
}

function safeUser(user) {
  return {
    id: user.id,
    username: user.username,
    display_name: user.display_name,
    avatar_url: user.avatar_url,
    is_online: user.is_online,
    last_seen: user.last_seen
  };
}

function authMiddleware(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ")
    ? header.slice(7)
    : "";

  if (!token) {
    return res.status(401).json({
      error: "Login required"
    });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.userId = decoded.userId;
    next();
  } catch {
    return res.status(401).json({
      error: "Invalid or expired token"
    });
  }
}

async function isMember(conversationId, userId) {
  const { data, error } = await supabase
    .from("love_conversation_members")
    .select("user_id")
    .eq("conversation_id", conversationId)
    .eq("user_id", userId)
    .maybeSingle();

  return !error && !!data;
}

// ===============================
// MAIN SERVER
// ===============================

app.get("/", (req, res) => {
  res.send("LOVE Video Call + Messenger Server is running ❤️");
});

app.get("/health", (req, res) => {
  res.json({ status: "online" });
});

// ===============================
// REGISTER
// ===============================

app.post("/api/register", async (req, res) => {
  try {
    const username = String(req.body.username || "")
      .trim()
      .toLowerCase();

    const displayName = String(req.body.display_name || "").trim();
    const password = String(req.body.password || "");

    if (!/^[a-z0-9_]{3,30}$/.test(username)) {
      return res.status(400).json({
        error: "Username must be 3-30 characters (letters, numbers, underscore)"
      });
    }

    if (displayName.length < 1 || displayName.length > 60) {
      return res.status(400).json({
        error: "Display name must be 1-60 characters"
      });
    }

    if (password.length < 8 || password.length > 72) {
      return res.status(400).json({
        error: "Password must be 8-72 characters"
      });
    }

    const { data: existing } = await supabase
      .from("love_users")
      .select("id")
      .eq("username", username)
      .maybeSingle();

    if (existing) {
      return res.status(409).json({
        error: "Username already exists"
      });
    }

    const passwordHash = await bcrypt.hash(password, 12);

    const { data: user, error } = await supabase
      .from("love_users")
      .insert({
        username,
        display_name: displayName,
        password_hash: passwordHash
      })
      .select("id, username, display_name, avatar_url, is_online, last_seen")
      .single();

    if (error) throw error;

    res.status(201).json({
      message: "Registration successful",
      token: createToken(user),
      user: safeUser(user)
    });
  } catch (error) {
    console.error("Register error:", error.message);
    res.status(500).json({
      error: "Registration failed"
    });
  }
});

// ===============================
// LOGIN
// ===============================

app.post("/api/login", async (req, res) => {
  try {
    const username = String(req.body.username || "")
      .trim()
      .toLowerCase();

    const password = String(req.body.password || "");

    const { data: user, error } = await supabase
      .from("love_users")
      .select("*")
      .eq("username", username)
      .maybeSingle();

    if (error || !user) {
      return res.status(401).json({
        error: "Invalid username or password"
      });
    }

    const validPassword = await bcrypt.compare(
      password,
      user.password_hash
    );

    if (!validPassword) {
      return res.status(401).json({
        error: "Invalid username or password"
      });
    }

    await supabase
      .from("love_users")
      .update({
        is_online: true,
        last_seen: new Date().toISOString()
      })
      .eq("id", user.id);

    res.json({
      message: "Login successful",
      token: createToken(user),
      user: safeUser({
        ...user,
        is_online: true
      })
    });
  } catch (error) {
    console.error("Login error:", error.message);
    res.status(500).json({
      error: "Login failed"
    });
  }
});

// ===============================
// CURRENT USER
// ===============================

app.get("/api/me", authMiddleware, async (req, res) => {
  const { data, error } = await supabase
    .from("love_users")
    .select("id, username, display_name, avatar_url, is_online, last_seen")
    .eq("id", req.userId)
    .maybeSingle();

  if (error || !data) {
    return res.status(404).json({
      error: "User not found"
    });
  }

  res.json({ user: safeUser(data) });
});

// ===============================
// USER LIST
// ===============================

app.get("/api/users", authMiddleware, async (req, res) => {
  const { data, error } = await supabase
    .from("love_users")
    .select("id, username, display_name, avatar_url, is_online, last_seen")
    .neq("id", req.userId)
    .order("username");

  if (error) {
    return res.status(500).json({
      error: "Could not load users"
    });
  }

  res.json({ users: data || [] });
});

// ===============================
// CREATE OR FIND PRIVATE CHAT
// ===============================

app.post(
  "/api/conversations/:username",
  authMiddleware,
  async (req, res) => {
    try {
      const username = String(req.params.username || "")
        .trim()
        .toLowerCase();

      const { data: otherUser, error: userError } = await supabase
        .from("love_users")
        .select("id, username, display_name, avatar_url")
        .eq("username", username)
        .maybeSingle();

      if (userError || !otherUser) {
        return res.status(404).json({
          error: "User not found"
        });
      }

      if (otherUser.id === req.userId) {
        return res.status(400).json({
          error: "You cannot chat with yourself"
        });
      }

      const { data: myMemberships, error: memberError } =
        await supabase
          .from("love_conversation_members")
          .select("conversation_id")
          .eq("user_id", req.userId);

      if (memberError) throw memberError;

      const ids = (myMemberships || []).map(
        item => item.conversation_id
      );

      if (ids.length > 0) {
        const { data: shared, error: sharedError } =
          await supabase
            .from("love_conversation_members")
            .select("conversation_id")
            .eq("user_id", otherUser.id)
            .in("conversation_id", ids);

        if (sharedError) throw sharedError;

        if (shared && shared.length > 0) {
          return res.json({
            conversation_id: shared[0].conversation_id,
            user: otherUser
          });
        }
      }

      const { data: conversation, error: createError } =
        await supabase
          .from("love_conversations")
          .insert({ conversation_type: "private" })
          .select("id")
          .single();

      if (createError) throw createError;

      const { error: insertError } = await supabase
        .from("love_conversation_members")
        .insert([
          {
            conversation_id: conversation.id,
            user_id: req.userId
          },
          {
            conversation_id: conversation.id,
            user_id: otherUser.id
          }
        ]);

      if (insertError) throw insertError;

      res.status(201).json({
        conversation_id: conversation.id,
        user: otherUser
      });
    } catch (error) {
      console.error("Conversation error:", error.message);
      res.status(500).json({
        error: "Could not create conversation"
      });
    }
  }
);

// ===============================
// MESSAGE HISTORY
// ===============================

app.get(
  "/api/messages/:conversationId",
  authMiddleware,
  async (req, res) => {
    try {
      const conversationId = req.params.conversationId;

      if (!(await isMember(conversationId, req.userId))) {
        return res.status(403).json({
          error: "Access denied"
        });
      }

      const { data, error } = await supabase
        .from("love_messages")
        .select("id, conversation_id, sender_id, message_text, message_type, created_at")
        .eq("conversation_id", conversationId)
        .order("created_at", { ascending: true })
        .limit(100);

      if (error) throw error;

      const messageIds = (data || []).map(message => message.id);

      let receipts = [];

      if (messageIds.length > 0) {
        const { data: receiptData, error: receiptError } = await supabase
          .from("love_message_receipts")
          .select("message_id, delivered_at, read_at")
          .in("message_id", messageIds);

        if (receiptError) throw receiptError;

        receipts = receiptData || [];
      }

      const messages = (data || []).map(message => {
        if (message.sender_id !== req.userId) {
          return message;
        }

        const messageReceipts = receipts.filter(
          receipt => receipt.message_id === message.id
        );

        let status = "sent";

        if (messageReceipts.some(receipt => receipt.read_at)) {
          status = "seen";
        } else if (messageReceipts.some(receipt => receipt.delivered_at)) {
          status = "delivered";
        }

        return {
          ...message,
          status
        };
      });

      res.json({ messages });

    } catch (error) {
      console.error("Messages error:", error.message);
      res.status(500).json({
        error: "Could not load messages"
      });
    }
  }
);

// ===============================
// SOCKET.IO AUTHENTICATION
// ===============================

io.on("connection", (socket) => {
  console.log("User connected:", socket.id);

  // Messenger authentication.
  // Video calling does not require this event.

  socket.on("authenticate", async (token, callback) => {
    try {
      const decoded = jwt.verify(token, JWT_SECRET);

      const { data: user, error } = await supabase
        .from("love_users")
        .select("id")
        .eq("id", decoded.userId)
        .maybeSingle();

      if (error || !user) {
        throw new Error("User not found");
      }

      socket.data.userId = user.id;
      socket.join("user:" + user.id);

      await supabase
        .from("love_users")
        .update({
          is_online: true,
          last_seen: new Date().toISOString()
        })
        .eq("id", user.id);

      if (typeof callback === "function") {
        callback({ success: true });
      }

      socket.broadcast.emit("user-online", {
        userId: user.id
      });

    } catch (error) {
      if (typeof callback === "function") {
        callback({
          success: false,
          error: "Authentication failed"
        });
      }
    }
  });

    // =====================================
  // LOVE USER-TO-USER CALL SYSTEM
  // =====================================

  // CALL USER
  socket.on("call-user", async (payload, callback) => {
    try {
      const callerId = socket.data.userId;

      if (!callerId) {
        throw new Error("Please login first");
      }

      const targetId = String(payload?.toUserId || "");
      const callType = payload?.callType === "Audio" ? "Audio" : "Video";

      if (!targetId || targetId === callerId) {
        throw new Error("Invalid user");
      }

      const alreadyBusy = [...activeCalls.values()].some(call =>
        call.callerId === callerId ||
        call.calleeId === callerId ||
        call.callerId === targetId ||
        call.calleeId === targetId
      );

      if (alreadyBusy) {
        throw new Error("One of the users is already in a call");
      }

      const { data: target, error } = await supabase
        .from("love_users")
        .select("id, username, display_name")
        .eq("id", targetId)
        .maybeSingle();

      if (error || !target) {
        throw new Error("User not found");
      }

      const targetSockets = await io
        .in("user:" + targetId)
        .fetchSockets();

      if (targetSockets.length === 0) {
        throw new Error("User is offline");
      }

      const { data: caller } = await supabase
        .from("love_users")
        .select("id, username, display_name")
        .eq("id", callerId)
        .maybeSingle();

      const room = "CALL-" + crypto.randomBytes(8).toString("hex").toUpperCase();

      const call = {
        room,
        callerId,
        calleeId: targetId,
        callerSocketId: socket.id,
        callType,
        status: "ringing"
      };

      activeCalls.set(room, call);

      let members = new Set();
      members.add(socket.id);

      rooms.set(room, members);

      socket.join(room);
      socket.data.room = room;

      io.to("user:" + targetId).emit("incoming-call", {
        room,
        callType,
        fromUserId: callerId,
        fromUsername: caller?.username || "",
        fromDisplayName: caller?.display_name || "LOVE User"
      });

      if (typeof callback === "function") {
        callback({
          success: true,
          room,
          message: "Calling..."
        });
      }

    } catch (error) {
      if (typeof callback === "function") {
        callback({
          success: false,
          error: error.message
        });
      }
    }
  });

  // ACCEPT CALL
  socket.on("accept-call", (payload, callback) => {
    try {
      const userId = socket.data.userId;
      const room = String(payload?.room || "");

      if (!userId) {
        throw new Error("Login required");
      }

      const call = activeCalls.get(room);

      if (!call || call.calleeId !== userId) {
        throw new Error("Call not found");
      }

      if (call.status !== "ringing") {
        throw new Error("Call is no longer available");
      }

      const members = rooms.get(room);

      if (!members || members.size >= 2) {
        throw new Error("Call room is unavailable");
      }

      members.add(socket.id);
      socket.join(room);
      socket.data.room = room;

      call.status = "connected";

      io.to(call.callerSocketId).emit("call-accepted", {
        room,
        callType: call.callType
      });

      if (typeof callback === "function") {
        callback({ success: true, room });
      }

    } catch (error) {
      if (typeof callback === "function") {
        callback({
          success: false,
          error: error.message
        });
      }
    }
  });

  // REJECT CALL
  socket.on("reject-call", (payload, callback) => {
    const userId = socket.data.userId;
    const room = String(payload?.room || "");
    const call = activeCalls.get(room);

    if (!call || call.calleeId !== userId) {
      if (typeof callback === "function") {
        callback({ success: false, error: "Call not found" });
      }
      return;
    }

    io.to(call.callerSocketId).emit("call-rejected", {
      room
    });

    const callerSocket = io.sockets.sockets.get(call.callerSocketId);

    if (callerSocket) {
      callerSocket.leave(room);
      callerSocket.data.room = null;
    }

    const members = rooms.get(room);
    if (members) members.clear();

    rooms.delete(room);
    activeCalls.delete(room);

    if (typeof callback === "function") {
      callback({ success: true });
    }
  });

  // CANCEL OUTGOING CALL
  socket.on("cancel-call", (payload) => {
    const userId = socket.data.userId;
    const room = String(payload?.room || "");
    const call = activeCalls.get(room);

    if (!call || call.callerId !== userId) return;

    io.to("user:" + call.calleeId).emit("call-cancelled", {
      room
    });

    const members = rooms.get(room);

    if (members) {
      for (const socketId of members) {
        const peer = io.sockets.sockets.get(socketId);
        if (peer) {
          peer.leave(room);
          peer.data.room = null;
        }
      }
    }

    rooms.delete(room);
    activeCalls.delete(room);
  });

  // Join a private chat room.

  socket.on("chat:join", async (conversationId, callback) => {
    try {
      const userId = socket.data.userId;

      if (!userId) {
        throw new Error("Authentication required");
      }

      if (!(await isMember(conversationId, userId))) {
        throw new Error("Access denied");
      }

      socket.join("chat:" + conversationId);

      if (typeof callback === "function") {
        callback({ success: true });
      }
    } catch (error) {
      if (typeof callback === "function") {
        callback({
          success: false,
          error: error.message
        });
      }
    }
  });
  // ===============================
  // TYPING INDICATOR
  // ===============================

  socket.on("chat:typing", (data) => {
    try {
      if (!socket.data.userId) return;

      const conversationId = String(
        data?.conversationId || ""
      );

      const room = "chat:" + conversationId;

      if (!socket.rooms.has(room)) return;

      socket.to(room).emit("chat:typing", {
        conversationId,
        isTyping: Boolean(data.isTyping)
      });

    } catch (error) {
      console.error("Typing event error:", error.message);
    }
  });
  
  // Send a Messenger message.
  

  socket.on("chat:send", async (payload, callback) => {
    
    try {
      const userId = socket.data.userId;

      if (!userId) {
        throw new Error("Authentication required");
      }

      const conversationId = String(
        payload?.conversationId || ""
      );

      const messageText = String(
        payload?.message_text || ""
      ).trim();

      if (!messageText || messageText.length > 5000) {
        throw new Error("Message must be 1-5000 characters");
      }

     if (!socket.rooms.has("chat:" + conversationId)) {
  throw new Error("Access denied");
}

      const { data: message, error } = await supabase
        .from("love_messages")
        .insert({
          conversation_id: conversationId,
          sender_id: userId,
          message_text: messageText,
          message_type: "text"
        })
        .select()
        .single();

     if (error) throw error;

// Find conversation members
const { data: members, error: membersError } = await supabase
  .from("love_conversation_members")
  .select("user_id")
  .eq("conversation_id", conversationId);

if (membersError) throw membersError;

// Find message recipients
const recipients = (members || [])
  .filter(member => member.user_id !== userId);

// Create delivery receipts
if (recipients.length > 0) {
  const receiptRows = recipients.map(member => ({
    message_id: message.id,
    user_id: member.user_id
  }));

  const { error: receiptError } = await supabase
    .from("love_message_receipts")
    .insert(receiptRows);

  if (receiptError) {
    console.error("Receipt creation error:", receiptError.message);
  }
}

// Send message to chat
io.to("chat:" + conversationId).emit(
  "chat:new-message",
  message
);

if (typeof callback === "function") {
  callback({
    success: true,
    message
  });
}
} catch (error) {
  if (typeof callback === "function") {
    callback({
      success: false,
      error: error.message
    });
  }
}
});

  
  // ===============================
  // MESSAGE DELIVERED STATUS
  // ===============================

  socket.on("chat:delivered", async (payload) => {
    try {
      const userId = socket.data.userId;
      const messageId = String(payload?.messageId || "");

      if (!userId || !messageId) return;

      // Check recipient's delivery receipt
      const { data: receipt, error: receiptError } = await supabase
        .from("love_message_receipts")
        .select("message_id, delivered_at")
        .eq("message_id", messageId)
        .eq("user_id", userId)
        .maybeSingle();

      if (receiptError) throw receiptError;
      if (!receipt || receipt.delivered_at) return;

      // Mark message as delivered
      const deliveredAt = new Date().toISOString();

      const { data: updated, error: updateError } = await supabase
        .from("love_message_receipts")
        .update({ delivered_at: deliveredAt })
        .eq("message_id", messageId)
        .eq("user_id", userId)
        .is("delivered_at", null)
        .select("message_id")
        .maybeSingle();

      if (updateError) throw updateError;
      if (!updated) return;

      // Find original sender
      const { data: message, error: messageError } = await supabase
        .from("love_messages")
        .select("sender_id")
        .eq("id", messageId)
        .maybeSingle();

      if (messageError) throw messageError;
      if (!message) return;

      // Notify sender
      io.to("user:" + message.sender_id).emit("message:status", {
        messageId,
        status: "delivered"
      });

    } catch (error) {
      console.error("Delivered status error:", error.message);
    }
  });

  
  // ===============================
  // MESSAGE READ / SEEN STATUS
  // ===============================

  socket.on("chat:read", async (payload) => {
    try {
      const userId = socket.data.userId;
      const conversationId = String(
        payload?.conversationId || ""
      );

      if (!userId || !conversationId) return;

      // Verify conversation membership
      if (!(await isMember(conversationId, userId))) return;

      // Find messages sent by other users
      const { data: messages, error: messagesError } = await supabase
        .from("love_messages")
        .select("id, sender_id")
        .eq("conversation_id", conversationId)
        .neq("sender_id", userId);

      if (messagesError) throw messagesError;

      const messageIds = (messages || []).map(message => message.id);

      if (messageIds.length === 0) return;

      // Mark unread receipts as seen
      const readAt = new Date().toISOString();

      const { data: updated, error: updateError } = await supabase
        .from("love_message_receipts")
        .update({
          delivered_at: readAt,
          read_at: readAt
        })
        .eq("user_id", userId)
        .in("message_id", messageIds)
        .is("read_at", null)
        .select("message_id");

      if (updateError) throw updateError;

      // Notify each original sender
      const updatedIds = new Set(
        (updated || []).map(item => item.message_id)
      );

      for (const message of messages || []) {
        if (updatedIds.has(message.id)) {
          io.to("user:" + message.sender_id).emit("message:status", {
            messageId: message.id,
            status: "seen"
          });
        }
      }

    } catch (error) {
      console.error("Read status error:", error.message);
    }
  });



  // ===============================
  // EXISTING VIDEO CALL SYSTEM
  // ===============================

  socket.on("join-room", (roomCode) => {
    const room = String(roomCode || "").toUpperCase();

    if (!/^[A-Z0-9-]{4,20}$/.test(room)) {
      socket.emit("error-message", "Invalid Room Code");
      return;
    }

    let members = rooms.get(room);

    if (!members) {
      members = new Set();
      rooms.set(room, members);
    }

    if (members.size >= 2) {
      socket.emit("room-full");
      return;
    }

    members.add(socket.id);
    socket.join(room);
    socket.data.room = room;

    socket.emit("joined-room", {
      room: room,
      count: members.size
    });

    console.log(socket.id, "joined room:", room);

    if (members.size === 2) {
      socket.to(room).emit("peer-joined");
    }
  });

  socket.on("offer", (data) => {
    const room = socket.data.room;

    if (!room || !data || data.room !== room) return;

    socket.to(room).emit("offer", data.offer);
  });

  socket.on("answer", (data) => {
    const room = socket.data.room;

    if (!room || !data || data.room !== room) return;

    socket.to(room).emit("answer", data.answer);
  });

  socket.on("ice-candidate", (data) => {
    const room = socket.data.room;

    if (!room || !data || data.room !== room) return;

    socket.to(room).emit(
      "ice-candidate",
      data.candidate
    );
  });

socket.on("hangup", () => {
  const room = socket.data.room;

  if (!room) return;

  const call = activeCalls.get(room);

  socket.to(room).emit("peer-left");

  if (call) {
    io.to("user:" + call.callerId).emit("call-ended", { room });
    io.to("user:" + call.calleeId).emit("call-ended", { room });

    activeCalls.delete(room);
  }

  const members = rooms.get(room);

  if (members) {
    for (const socketId of members) {
      const peer = io.sockets.sockets.get(socketId);

      if (peer) {
        peer.leave(room);
        peer.data.room = null;
      }
    }
  }

  rooms.delete(room);
});
  // ===============================
  // DISCONNECT
  // ===============================

socket.on("disconnecting", () => {
  const room = socket.data.room;

  if (!room) return;

  const call = activeCalls.get(room);

  if (call) {
    io.to("user:" + call.callerId).emit("call-ended", { room });
    io.to("user:" + call.calleeId).emit("call-ended", { room });

    activeCalls.delete(room);
  }

  socket.to(room).emit("peer-left");

  const members = rooms.get(room);

  if (members) {
    for (const socketId of members) {
      const peer = io.sockets.sockets.get(socketId);

      if (peer && peer.id !== socket.id) {
        peer.leave(room);
        peer.data.room = null;
      }
    }
  }

  rooms.delete(room);

  console.log(socket.id, "left room:", room);
});
  socket.on("disconnect", async () => {
    const userId = socket.data.userId;

    if (userId) {
      const stillConnected = [...io.sockets.sockets.values()]
        .some(s => s.id !== socket.id && s.data.userId === userId);

      if (!stillConnected) {
  const lastSeen = new Date().toISOString();

  await supabase
    .from("love_users")
    .update({
      is_online: false,
      last_seen: lastSeen
    })
    .eq("id", userId);

  socket.broadcast.emit("user-offline", {
    userId,
    last_seen: lastSeen
  });
}
    }

    console.log("User disconnected:", socket.id);
  });
});

// ===============================
// START SERVER
// ===============================

const PORT = process.env.PORT || 3000;

server.listen(PORT, () => {
  console.log(`LOVE Server running on port ${PORT}`);
});
