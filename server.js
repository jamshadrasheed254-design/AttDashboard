const express = require('express');
const { Pool } = require('pg'); // Changed from sqlite3 to pg
const bodyParser = require('body-parser');
const cors = require('cors');
const multer = require('multer');
const xlsx = require('xlsx');
const fs = require('fs');

const app = express();
const upload = multer({ dest: 'uploads/' });

// Database Connection for Render
// Ensure you have a Environment Variable named DATABASE_URL in Render
const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false } // Required for Render/Heroku Managed Databases
});

app.use(cors());
app.use(bodyParser.json());
app.use(express.static('.'));

// INITIALIZE DATABASE TABLES (PostgreSQL Syntax)
const initDb = async () => {
    try {
        await pool.query(`CREATE TABLE IF NOT EXISTS employees (
            id SERIAL PRIMARY KEY, 
            name TEXT UNIQUE, 
            leave_start_date TEXT
        )`);
        
        await pool.query(`CREATE TABLE IF NOT EXISTS projects (
            job_number TEXT PRIMARY KEY, 
            project_name TEXT
        )`);
        
        await pool.query(`CREATE TABLE IF NOT EXISTS logs (
            id SERIAL PRIMARY KEY, 
            name TEXT, 
            job TEXT, 
            proj TEXT, 
            date TEXT, 
            hrs TEXT
        )`);

        // Default System Projects
        await pool.query("INSERT INTO projects (job_number, project_name) VALUES ($1, $2) ON CONFLICT (job_number) DO NOTHING", ['LEAVE', 'ANNUAL LEAVE']);
        await pool.query("INSERT INTO projects (job_number, project_name) VALUES ($1, $2) ON CONFLICT (job_number) DO NOTHING", ['SICK', 'SICK LEAVE']);
        
        console.log("Database initialized successfully");
    } catch (err) {
        console.error("Database init error:", err);
    }
};
initDb();

// --- API ROUTES ---

// AUTHENTICATION
app.post('/api/login', (req, res) => {
    const { role, pass } = req.body;
    const creds = { 'admin': 'C0mpl!c@ted', 'lead': 'Lead!2025' };
    if (creds[role] && pass === creds[role]) res.json({ success: true });
    else res.json({ success: false });
});

// DATA ACCESS
app.get('/api/data', async (req, res) => {
    try {
        const emps = await pool.query("SELECT * FROM employees ORDER BY name ASC");
        const projs = await pool.query("SELECT * FROM projects ORDER BY job_number ASC");
        const logs = await pool.query("SELECT * FROM logs ORDER BY id DESC LIMIT 1000");
        res.json({ 
            employees: emps.rows, 
            projects: projs.rows, 
            logs: logs.rows 
        });
    } catch (err) { res.status(500).send(err.message); }
});

// LOGS MANAGEMENT
app.post('/api/logs', async (req, res) => {
    try {
        const { name, job, proj, date, hrs } = req.body;
        await pool.query("INSERT INTO logs (name, job, proj, date, hrs) VALUES ($1,$2,$3,$4,$5)", [name, job, proj, date, hrs]);
        res.sendStatus(200);
    } catch (err) { res.status(500).send(err.message); }
});

app.post('/api/logs/delete-multiple', async (req, res) => {
    try {
        const { ids } = req.body;
        if (!ids || ids.length === 0) return res.sendStatus(400);
        // Postgres uses $1, $2 for parameters
        const params = ids.map((_, i) => `$${i + 1}`).join(",");
        await pool.query(`DELETE FROM logs WHERE id IN (${params})`, ids);
        res.sendStatus(200);
    } catch (err) { res.status(500).send(err.message); }
});

app.delete('/api/logs/:id', async (req, res) => {
    try {
        await pool.query("DELETE FROM logs WHERE id = $1", [req.params.id]);
        res.sendStatus(200);
    } catch (err) { res.status(500).send(err.message); }
});

app.get('/api/logs/filter', async (req, res) => {
    try {
        const { name, start, end } = req.query;
        let query = "SELECT * FROM logs WHERE date BETWEEN $1 AND $2";
        let params = [start, end];
        if (name && name !== "All") { 
            query += " AND name = $3"; 
            params.push(name); 
        }
        const result = await pool.query(query, params);
        res.json(result.rows);
    } catch (err) { res.status(500).send(err.message); }
});

// LEAVE BALANCE (Sick + Annual)
app.get('/api/leave-balance/:name', async (req, res) => {
    try {
        const name = req.params.name;
        const empRes = await pool.query("SELECT leave_start_date FROM employees WHERE name = $1", [name]);
        if (empRes.rows.length === 0) return res.status(404).json({ error: "Not found" });
        
        const emp = empRes.rows[0];
        const startDate = new Date(emp.leave_start_date || new Date());
        const diffDays = Math.ceil(Math.abs(new Date() - startDate) / (1000 * 60 * 60 * 24));
        const accrued = (diffDays * (30 / 365.25)).toFixed(2);

        const annualRes = await pool.query("SELECT COUNT(*) as taken FROM logs WHERE name = $1 AND job = 'LEAVE'", [name]);
        const sickRes = await pool.query("SELECT COUNT(*) as sick FROM logs WHERE name = $1 AND job = 'SICK'", [name]);

        const taken = parseInt(annualRes.rows[0].taken) || 0;
        const sick = parseInt(sickRes.rows[0].sick) || 0;

        res.json({ 
            accrued, 
            taken, 
            sick,
            balance: (accrued - taken).toFixed(2), 
            startDate: emp.leave_start_date 
        });
    } catch (err) { res.status(500).send(err.message); }
});

// ADMIN ROUTES
app.delete('/api/employees/:id', async (req, res) => {
    try {
        await pool.query("DELETE FROM employees WHERE id = $1", [req.params.id]);
        res.sendStatus(200);
    } catch (err) { res.status(500).send(err.message); }
});

app.delete('/api/projects/:job', async (req, res) => {
    try {
        await pool.query("DELETE FROM projects WHERE job_number = $1", [req.params.job]);
        res.sendStatus(200);
    } catch (err) { res.status(500).send(err.message); }
});

app.put('/api/projects/:job', async (req, res) => {
    try {
        await pool.query("UPDATE projects SET project_name = $1 WHERE job_number = $2", [req.body.project_name, req.params.job]);
        res.sendStatus(200);
    } catch (err) { res.status(500).send(err.message); }
});

app.put('/api/employees/:id/leave-start', async (req, res) => {
    try {
        await pool.query("UPDATE employees SET leave_start_date = $1 WHERE id = $2", [req.body.date, req.params.id]);
        res.sendStatus(200);
    } catch (err) { res.status(500).send(err.message); }
});

app.post('/api/admin/import', upload.single('file'), async (req, res) => {
    try {
        const workbook = xlsx.readFile(req.file.path);
        const data = xlsx.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]]);
        const today = new Date().toISOString().split('T')[0];

        for (const r of data) {
            if (r.EmployeeName) {
                await pool.query("INSERT INTO employees (name, leave_start_date) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING", [r.EmployeeName, today]);
            }
            if (r.JobNumber && r.ProjectName) {
                await pool.query("INSERT INTO projects (job_number, project_name) VALUES ($1, $2) ON CONFLICT (job_number) DO UPDATE SET project_name = $2", [r.JobNumber.toString(), r.ProjectName]);
            }
        }
        fs.unlinkSync(req.file.path);
        res.json({ message: "Import successful" });
    } catch (err) { res.status(500).send(err.message); }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));