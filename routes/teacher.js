const express = require('express');
const { v4: uuidv4 } = require('uuid');
const ExcelJS = require('exceljs');
const { prepare } = require('../db');
const { authenticateToken, requireRole } = require('../middleware/auth');

const router = express.Router();

// POST /api/teacher/session — Create new attendance session
router.post('/session', authenticateToken, requireRole('teacher'), (req, res) => {
  try {
    const { subject, durationMinutes } = req.body;

    if (!subject) {
      return res.status(400).json({ error: 'Subject is required.' });
    }

    const duration = durationMinutes || 15;
    const sessionCode = uuidv4().slice(0, 8).toUpperCase();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + duration * 60000);

    const result = prepare(
      'INSERT INTO sessions (teacher_id, subject, session_code, created_at, expires_at) VALUES (?, ?, ?, ?, ?)'
    ).run(req.user.id, subject, sessionCode, now.toISOString(), expiresAt.toISOString());

    const session = {
      id: result.lastInsertRowid,
      subject,
      sessionCode,
      createdAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
      teacherName: req.user.name
    };

    // Emit via Socket.IO
    const io = req.app.get('io');
    if (io) {
      io.emit('new-session', session);
    }

    res.status(201).json({
      message: 'Session created successfully!',
      session
    });
  } catch (err) {
    console.error('Create session error:', err);
    res.status(500).json({ error: 'Failed to create session.' });
  }
});

// GET /api/teacher/sessions — List all sessions by this teacher
router.get('/sessions', authenticateToken, requireRole('teacher'), (req, res) => {
  try {
    const sessions = prepare(`
      SELECT s.*, 
        (SELECT COUNT(*) FROM attendance a WHERE a.session_id = s.id) as attendee_count
      FROM sessions s 
      WHERE s.teacher_id = ? 
      ORDER BY s.created_at DESC
    `).all(req.user.id);

    res.json({ sessions });
  } catch (err) {
    console.error('List sessions error:', err);
    res.status(500).json({ error: 'Failed to fetch sessions.' });
  }
});

// GET /api/teacher/session/:id/attendance — Get attendance list
router.get('/session/:id/attendance', authenticateToken, requireRole('teacher'), (req, res) => {
  try {
    const session = prepare('SELECT * FROM sessions WHERE id = ? AND teacher_id = ?')
      .get(parseInt(req.params.id), req.user.id);

    if (!session) {
      return res.status(404).json({ error: 'Session not found.' });
    }

    const attendees = prepare(`
      SELECT u.id, u.name, u.email, a.marked_at 
      FROM attendance a 
      JOIN users u ON a.student_id = u.id 
      WHERE a.session_id = ?
      ORDER BY a.marked_at ASC
    `).all(parseInt(req.params.id));

    const totalStudents = prepare("SELECT COUNT(*) as count FROM users WHERE role = 'student'").get();

    res.json({
      session,
      attendees,
      totalStudents: totalStudents.count,
      presentCount: attendees.length,
      absentCount: totalStudents.count - attendees.length
    });
  } catch (err) {
    console.error('Get attendance error:', err);
    res.status(500).json({ error: 'Failed to fetch attendance.' });
  }
});

// GET /api/teacher/session/:id/export — Export attendance as Excel
router.get('/session/:id/export', authenticateToken, requireRole('teacher'), async (req, res) => {
  try {
    const session = prepare('SELECT * FROM sessions WHERE id = ? AND teacher_id = ?')
      .get(parseInt(req.params.id), req.user.id);

    if (!session) {
      return res.status(404).json({ error: 'Session not found.' });
    }

    const allStudents = prepare("SELECT id, name, email FROM users WHERE role = 'student'").all();

    const presentIds = prepare('SELECT student_id FROM attendance WHERE session_id = ?')
      .all(parseInt(req.params.id))
      .map(a => a.student_id);

    // Build Excel
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Attendance');

    worksheet.columns = [
      { header: 'S.No', key: 'sno', width: 8 },
      { header: 'Student Name', key: 'name', width: 25 },
      { header: 'Email', key: 'email', width: 30 },
      { header: 'Status', key: 'status', width: 15 }
    ];

    worksheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 12 };
    worksheet.getRow(1).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF4472C4' }
    };

    allStudents.forEach((student, index) => {
      const isPresent = presentIds.includes(student.id);
      const row = worksheet.addRow({
        sno: index + 1,
        name: student.name,
        email: student.email,
        status: isPresent ? 'PRESENT' : 'ABSENT'
      });

      if (!isPresent) {
        row.getCell('status').font = { color: { argb: 'FFFF0000' }, bold: true };
      } else {
        row.getCell('status').font = { color: { argb: 'FF00B050' }, bold: true };
      }
    });

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename=attendance_${session.subject}_${session.session_code}.xlsx`);

    await workbook.xlsx.write(res);
    res.end();
  } catch (err) {
    console.error('Export error:', err);
    res.status(500).json({ error: 'Failed to export attendance.' });
  }
});

module.exports = router;
