use serde::{Deserialize, Serialize};
use std::fmt;

#[derive(Serialize, Deserialize, Debug, Clone)]
pub enum ErrorSeverity {
    Critical, // App-level blocks (Governance missing, ANTIGRAVITY failed)
    High,     // Action blocks (Boundary violation, Trust violation)
    Medium,   // Sub-system issues (P2P auth, model timeout)
    Low,      // Minor warnings
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct TrierError {
    pub code: String,
    pub severity: ErrorSeverity,
    pub title: String,
    pub message: String,
    pub affected_resource: Option<String>,
    pub recommended_fix: Option<String>,
    pub retryable: bool,
}

impl TrierError {
    pub fn new(code: &str, severity: ErrorSeverity, title: &str, message: &str) -> Self {
        Self {
            code: code.to_string(),
            severity,
            title: title.to_string(),
            message: message.to_string(),
            affected_resource: None,
            recommended_fix: None,
            retryable: false,
        }
    }

    pub fn with_resource(mut self, resource: &str) -> Self {
        self.affected_resource = Some(resource.to_string());
        self
    }

    pub fn with_fix(mut self, fix: &str) -> Self {
        self.recommended_fix = Some(fix.to_string());
        self
    }

    pub fn retryable(mut self, r: bool) -> Self {
        self.retryable = r;
        self
    }

    pub fn to_string_err(&self) -> String {
        serde_json::to_string(self).unwrap_or_else(|_| self.message.clone())
    }
}

impl fmt::Display for TrierError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.to_string_err())
    }
}

impl std::error::Error for TrierError {}

/// Last-resort fallback for unexpected internal errors that have no specific TrierError
/// construction. Governance / ANTIGRAVITY / Boundary / Trust failures must NEVER reach this
/// path — those must call TrierError::new(...) explicitly with the correct severity and code.
/// Medium is intentionally correct here: an error this path catches is truly unexpected and
/// not a user-actionable governance or security event.
impl From<String> for TrierError {
    fn from(err: String) -> Self {
        TrierError::new(
            "INTERNAL_ERROR",
            ErrorSeverity::Medium,
            "Internal System Error",
            &err,
        )
    }
}

/// See the From<String> impl above for usage constraints.
impl From<&str> for TrierError {
    fn from(err: &str) -> Self {
        TrierError::new(
            "INTERNAL_ERROR",
            ErrorSeverity::Medium,
            "Internal System Error",
            err,
        )
    }
}

impl From<sqlx::Error> for TrierError {
    fn from(err: sqlx::Error) -> Self {
        use sqlx::error::ErrorKind;
        match &err {
            sqlx::Error::Database(db_err) => {
                match db_err.kind() {
                    ErrorKind::UniqueViolation => TrierError::new(
                        "DB_CONSTRAINT_UNIQUE", ErrorSeverity::High,
                        "Database Constraint Violation", "A unique constraint was violated.",
                    ).retryable(false),
                    ErrorKind::ForeignKeyViolation => TrierError::new(
                        "DB_CONSTRAINT_FK", ErrorSeverity::High,
                        "Database Constraint Violation", "A foreign key constraint was violated.",
                    ).retryable(false),
                    ErrorKind::NotNullViolation => TrierError::new(
                        "DB_CONSTRAINT_NOT_NULL", ErrorSeverity::High,
                        "Database Constraint Violation", "A NOT NULL constraint was violated.",
                    ).retryable(false),
                    ErrorKind::CheckViolation => TrierError::new(
                        "DB_CONSTRAINT_CHECK", ErrorSeverity::High,
                        "Database Constraint Violation", "A CHECK constraint was violated.",
                    ).retryable(false),
                    _ => {
                        // db_err.message() is SQLite's own status text — not raw SQL or bound values.
                        // Use it only to detect lock/busy category; never include it verbatim in output.
                        let locked = db_err.message().contains("locked") || db_err.message().contains("busy");
                        if locked {
                            TrierError::new(
                                "DB_LOCKED", ErrorSeverity::High,
                                "Database Locked", "The database is locked or busy. Retry may succeed.",
                            ).retryable(true)
                        } else {
                            TrierError::new(
                                "DATABASE_ERROR", ErrorSeverity::High,
                                "Database Operation Failed", "A database error occurred.",
                            ).retryable(true)
                        }
                    }
                }
            }
            sqlx::Error::RowNotFound => TrierError::new(
                "DB_ROW_NOT_FOUND", ErrorSeverity::Medium,
                "Record Not Found", "The requested record does not exist.",
            ).retryable(false),
            sqlx::Error::ColumnNotFound(col) => TrierError::new(
                "DB_SCHEMA_MISMATCH", ErrorSeverity::High,
                "Database Schema Mismatch",
                &format!("Column '{}' not found — database may need migration.", col),
            ).retryable(false),
            sqlx::Error::PoolTimedOut => TrierError::new(
                "DB_POOL_TIMEOUT", ErrorSeverity::High,
                "Database Connection Timeout",
                "The database connection pool timed out. The database may be under load.",
            ).retryable(true),
            sqlx::Error::PoolClosed => TrierError::new(
                "DB_POOL_CLOSED", ErrorSeverity::High,
                "Database Connection Closed", "The database connection pool has been closed.",
            ).retryable(false),
            sqlx::Error::Io(_) => TrierError::new(
                "DB_IO_ERROR", ErrorSeverity::High,
                "Database File Error",
                "Could not open or access the database file. Check disk access and permissions.",
            ).retryable(false),
            sqlx::Error::Migrate(_) => TrierError::new(
                "DB_MIGRATION_ERROR", ErrorSeverity::Critical,
                "Database Migration Failed",
                "The database schema is out of date or migration failed. The application may need to be updated.",
            ).retryable(false),
            sqlx::Error::Tls(_) => TrierError::new(
                "DB_TLS_ERROR", ErrorSeverity::High,
                "Database TLS Error", "Database TLS or connection setup failed.",
            ).retryable(false),
            _ => TrierError::new(
                "DATABASE_ERROR", ErrorSeverity::High,
                "Database Operation Failed", "An unexpected database error occurred.",
            ).retryable(true),
        }
    }
}

impl From<std::io::Error> for TrierError {
    fn from(err: std::io::Error) -> Self {
        TrierError::new(
            "IO_ERROR",
            ErrorSeverity::Medium,
            "File System Error",
            &err.to_string(),
        )
        .retryable(true)
    }
}
