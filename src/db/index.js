import mysql from 'mysql2/promise';

export function isMysqlConfigured() {
  return Boolean(process.env.MYSQL_HOST || process.env.DB_HOST);
}

export function getPool() {
  if (!isMysqlConfigured()) {
    return null;
  }

  if (!globalThis._mysqlPool) {
    globalThis._mysqlPool = mysql.createPool({
      host: process.env.MYSQL_HOST || process.env.DB_HOST,
      port: Number(process.env.MYSQL_PORT || process.env.DB_PORT || 3306),
      user: process.env.MYSQL_USER || process.env.DB_USER || 'root',
      password: process.env.MYSQL_PASSWORD || process.env.DB_PASSWORD || '',
      database: process.env.MYSQL_DATABASE || process.env.DB_NAME || 'labfix',
      waitForConnections: true,
      connectionLimit: 10,
      connectTimeout: 15000,
    });
  }

  return globalThis._mysqlPool;
}
