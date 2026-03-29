const express = require('express');
const { prepare } = require('../db');
const { authenticateToken, requireRole } = require('../middleware/auth');

const router = express.Router();

// POST /api/student/mark-attendance
router.post('/mark-attendance', authenticateToken, requireRole('student'), (req, res) => {
  try {
    const { sessionCode } = req.body;

    if (!sessionCode) {
      return res.status(400).json({ error: 'Session code is required.' });
    }

    const session = prepare('SELECT * FROM sessions WHERE session_code = ?').get(sessionCode);

    if (!session) {
      return res.status(404).json({ error: 'Invalid session code. Session not found.' });
    }

    // Check if session has expired
    const now = new Date();
    const expiresAt = new Date(session.expires_at);
    if (now > expiresAt) {
      return res.status(400).json({ error: 'This session has expired. Attendance cannot be marked.' });
    }

    // Check if already marked
    const existing = prepare(
      'SELECT id FROM attendance WHERE session_id = ? AND student_id = ?'
    ).get(session.id, req.user.id);

    if (existing) {
      return res.status(409).json({ error: 'Attendance already marked for this session.' });
    }

    // Mark attendance
    prepare(
      'INSERT INTO attendance (session_id, student_id) VALUES (?, ?)'
    ).run(session.id, req.user.id);

    // Notify via Socket.IO
    const io = req.app.get('io');
    if (io) {
      io.emit('attendance-marked', {
        sessionId: session.id,
        studentName: req.user.name,
        studentEmail: req.user.email,
        markedAt: new Date().toISOString()
      });
    }

    res.json({
      message: 'Attendance marked successfully! ✓',
      session: {
        subject: session.subject,
        sessionCode: session.session_code
      }
    });
  } catch (err) {
    console.error('Mark attendance error:', err);
    res.status(500).json({ error: 'Failed to mark attendance.' });
  }
});

// GET /api/student/attendance
router.get('/attendance', authenticateToken, requireRole('student'), (req, res) => {
  try {
    const records = prepare(`
      SELECT s.subject, s.session_code, s.created_at as session_date, 
             a.marked_at, u.name as teacher_name
      FROM attendance a
      JOIN sessions s ON a.session_id = s.id
      JOIN users u ON s.teacher_id = u.id
      WHERE a.student_id = ?
      ORDER BY a.marked_at DESC
    `).all(req.user.id);

    res.json({ attendance: records });
  } catch (err) {
    console.error('Get attendance history error:', err);
    res.status(500).json({ error: 'Failed to fetch attendance history.' });
  }
});

module.exports = router;
