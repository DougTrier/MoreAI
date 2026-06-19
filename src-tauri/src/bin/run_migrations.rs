// run_migrations.rs — One-shot dev tool to apply pending migrations to the dev database.
// Usage:
//   cargo run --bin run_migrations -- sqlite://path/to/more_ai.db
//   $env:MORE_AI_DB_URL="sqlite://path/to/more_ai.db"; cargo run --bin run_migrations
// Run this after adding new migration files to bring the dev DB up to date
// so that sqlx::query! macros can validate against the new schema at compile time.

#[path = "../profile_migrations.rs"]
mod profile_migrations;

#[tokio::main]
async fn main() {
    let db_url = std::env::args()
        .nth(1)
        .or_else(|| std::env::var("MORE_AI_DB_URL").ok())
        .unwrap_or_else(|| "sqlite://more_ai.db".to_string());
    println!("Connecting to: {db_url}");

    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect(&db_url)
        .await
        .expect("Failed to connect to dev database");

    println!("Running pending migrations...");
    profile_migrations::migrator()
        .run(&pool)
        .await
        .expect("Migration failed");

    println!("Done — all migrations applied.");
    pool.close().await;
}
