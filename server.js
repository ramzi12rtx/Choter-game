const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: { origin: '*', methods: ['GET', 'POST'] }
});

app.use(cors());
app.use(express.json());
app.use(express.static(__dirname));

// ========== حالة اللعبة ==========
const players = {}; // { socketId: { x, y, hp, kills, deaths, name, color, rotation } }
const bullets = []; // { x, y, vx, vy, owner, damage }
const walls = [];   // عوائق الخريطة

// توليد خريطة عشوائية
function generateMap() {
    walls.length = 0;
    // جدران خارجية
    for (let x = 0; x < 2000; x += 50) {
        walls.push({ x, y: 0, w: 50, h: 50 });
        walls.push({ x, y: 1550, w: 50, h: 50 });
    }
    for (let y = 0; y < 1600; y += 50) {
        walls.push({ x: 0, y, w: 50, h: 50 });
        walls.push({ x: 1950, y, w: 50, h: 50 });
    }
    // عوائق داخلية عشوائية
    for (let i = 0; i < 40; i++) {
        walls.push({
            x: 100 + Math.random() * 1700,
            y: 100 + Math.random() * 1300,
            w: 50 + Math.random() * 100,
            h: 50 + Math.random() * 100
        });
    }
}
generateMap();

// تصادم دائري مع مستطيل
function circleRectCollision(cx, cy, radius, rx, ry, rw, rh) {
    const closestX = Math.max(rx, Math.min(cx, rx + rw));
    const closestY = Math.max(ry, Math.min(cy, ry + rh));
    const dx = cx - closestX;
    const dy = cy - closestY;
    return (dx * dx + dy * dy) < (radius * radius);
}

// حلقة اللعبة (60 مرة في الثانية)
setInterval(() => {
    // تحديث الرصاص
    for (let i = bullets.length - 1; i >= 0; i--) {
        const b = bullets[i];
        b.x += b.vx;
        b.y += b.vy;

        // خروج من الخريطة
        if (b.x < 0 || b.x > 2000 || b.y < 0 || b.y > 1600) {
            bullets.splice(i, 1);
            continue;
        }

        // تصادم مع الجدران
        let hitWall = false;
        for (const w of walls) {
            if (circleRectCollision(b.x, b.y, 4, w.x, w.y, w.w, w.h)) {
                hitWall = true;
                break;
            }
        }
        if (hitWall) {
            bullets.splice(i, 1);
            continue;
        }

        // تصادم مع اللاعبين
        for (const [id, p] of Object.entries(players)) {
            if (id === b.owner) continue;
            const dx = b.x - p.x;
            const dy = b.y - p.y;
            const dist = Math.sqrt(dx * dx + dy * dy);
            if (dist < 18) {
                p.hp -= b.damage;
                bullets.splice(i, 1);
                if (p.hp <= 0) {
                    // اللاعب يموت
                    if (players[b.owner]) {
                        players[b.owner].kills++;
                    }
                    p.deaths++;
                    // إعادة إحياء
                    p.hp = 100;
                    p.x = 200 + Math.random() * 1600;
                    p.y = 200 + Math.random() * 1200;
                    // إرسال حدث القتل
                    io.emit('killFeed', {
                        killer: players[b.owner]?.name || 'غير معروف',
                        victim: p.name
                    });
                }
                break;
            }
        }
    }

    // إرسال حالة اللعبة لجميع اللاعبين
    io.emit('gameState', {
        players: Object.fromEntries(
            Object.entries(players).map(([id, p]) => [id, {
                x: p.x, y: p.y, hp: p.hp, kills: p.kills,
                deaths: p.deaths, name: p.name, color: p.color,
                rotation: p.rotation
            }])
        ),
        bullets: bullets.map(b => ({ x: b.x, y: b.y })),
        walls: walls
    });
}, 1000 / 60); // 60 FPS

// ========== اتصالات اللاعبين ==========
io.on('connection', (socket) => {
    console.log('👤 لاعب جديد:', socket.id);

    // إضافة لاعب
    const colors = ['#e74c3c', '#3498db', '#2ecc71', '#f39c12', '#9b59b6', '#1abc9c', '#e67e22'];
    players[socket.id] = {
        x: 200 + Math.random() * 1600,
        y: 200 + Math.random() * 1200,
        hp: 100,
        kills: 0,
        deaths: 0,
        name: 'جندي',
        color: colors[Math.floor(Math.random() * colors.length)],
        rotation: 0
    };

    // إرسال الخريطة للاعب الجديد
    socket.emit('mapData', { walls, playerId: socket.id });

    // تحديث الاسم
    socket.on('setName', (name) => {
        if (players[socket.id]) {
            players[socket.id].name = name.substring(0, 15);
        }
    });

    // تحديث حركة اللاعب
    socket.on('move', (data) => {
        const p = players[socket.id];
        if (!p) return;

        const speed = 4;
        let newX = p.x + data.dx * speed;
        let newY = p.y + data.dy * speed;

        // تصادم مع الجدران
        let canMoveX = true;
        let canMoveY = true;
        for (const w of walls) {
            if (circleRectCollision(newX, p.y, 16, w.x, w.y, w.w, w.h)) canMoveX = false;
            if (circleRectCollision(p.x, newY, 16, w.x, w.y, w.w, w.h)) canMoveY = false;
        }

        if (canMoveX && newX > 10 && newX < 1990) p.x = newX;
        if (canMoveY && newY > 10 && newY < 1590) p.y = newY;
        p.rotation = data.rotation;
    });

    // إطلاق نار
    socket.on('shoot', (data) => {
        const p = players[socket.id];
        if (!p) return;
        const speed = 10;
        bullets.push({
            x: p.x,
            y: p.y,
            vx: Math.cos(data.angle) * speed,
            vy: Math.sin(data.angle) * speed,
            owner: socket.id,
            damage: 25
        });
        // تحديد عدد الرصاصات
        if (bullets.length > 200) bullets.splice(0, 50);
    });

    // قطع الاتصال
    socket.on('disconnect', () => {
        console.log('👋 لاعب غادر:', socket.id);
        delete players[socket.id];
    });
});

// ========== تشغيل الخادم ==========
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`🔫 خادم لعبة الحرب يعمل على المنفذ ${PORT}`);
    console.log(`🌐 افتح المتصفح وادخل اللعبة!`);
});