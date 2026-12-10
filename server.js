
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

const rooms = new Map();

app.get("/", (req, res) => {
  res.send("LOVE Signaling Server is running ❤️");
});

io.on("connection", (socket) => {
  console.log("User connected:", socket.id);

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

    if (room) {
      socket.to(room).emit("peer-left");
    }
  });

  socket.on("disconnecting", () => {
    const room = socket.data.room;

    if (room) {
      socket.to(room).emit("peer-left");

      const members = rooms.get(room);

      if (members) {
        members.delete(socket.id);

        if (members.size === 0) {
          rooms.delete(room);
        }
      }

      console.log(socket.id, "left room:", room);
    }
  });

  socket.on("disconnect", () => {
    console.log("User disconnected:", socket.id);
  });
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, () => {
  console.log(`LOVE Server running on port ${PORT}`);
});
