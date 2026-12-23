const path = require('path');
const fs = require('fs');
const { app } = require('electron');
const sqlite3 = require('@vscode/sqlite3');

class DatabaseManager {
  constructor() {
    this.db = null;
    this.userDbPath = path.join(app.getPath('userData'), 'migration.db');
    this.templateDbPath = app.isPackaged
      ? path.join(process.resourcesPath, 'template.db')
      : path.join(__dirname, '../../resources/template.db');
  }

  async init() {
    const dir = path.dirname(this.userDbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    if (!fs.existsSync(this.userDbPath) && fs.existsSync(this.templateDbPath)) {
      fs.copyFileSync(this.templateDbPath, this.userDbPath);
    }
    await this.connect();
    await this.ensureSchema();
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.db = new sqlite3.Database(this.userDbPath, (err) => {
        if (err) return reject(err);
        this.db.run('PRAGMA foreign_keys = ON;', (pragmaErr) => {
          if (pragmaErr) return reject(pragmaErr);
          resolve();
        });
      });
    });
  }

  close() {
    return new Promise((resolve, reject) => {
      if (!this.db) return resolve();
      this.db.close((err) => {
        if (err) return reject(err);
        this.db = null;
        resolve();
      });
    });
  }

  async reset() {
    await this.close();
    if (fs.existsSync(this.userDbPath)) {
      fs.unlinkSync(this.userDbPath);
    }
    await this.init();
  }

  run(sql, params = []) {
    return new Promise((resolve, reject) => {
      this.db.run(sql, params, function (err) {
        if (err) return reject(err);
        resolve({ lastID: this.lastID, changes: this.changes });
      });
    });
  }

  all(sql, params = []) {
    return new Promise((resolve, reject) => {
      this.db.all(sql, params, (err, rows) => {
        if (err) return reject(err);
        resolve(rows);
      });
    });
  }

  get(sql, params = []) {
    return new Promise((resolve, reject) => {
      this.db.get(sql, params, (err, row) => {
        if (err) return reject(err);
        resolve(row);
      });
    });
  }

  async ensureSchema() {
    await this.run(`
      CREATE TABLE IF NOT EXISTS migration_batches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await this.run(`
      CREATE TABLE IF NOT EXISTS migration_jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        batch_id INTEGER REFERENCES migration_batches(id) ON DELETE CASCADE,
        source_file_path TEXT NOT NULL,
        file_name TEXT NOT NULL,
        status TEXT NOT NULL,
        spreadsheet_id TEXT,
        spreadsheet_url TEXT,
        script_id TEXT,
        warning_count INTEGER DEFAULT 0,
        analysis_json TEXT,
        error_message TEXT,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await this.run(`
      CREATE TABLE IF NOT EXISTS migration_revisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id INTEGER REFERENCES migration_jobs(id) ON DELETE CASCADE,
        revision_no INTEGER NOT NULL,
        user_prompt TEXT,
        generated_files_json TEXT,
        warning_summary TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);
  }
}

module.exports = new DatabaseManager();
