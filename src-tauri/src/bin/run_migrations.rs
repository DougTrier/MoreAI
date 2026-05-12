// run_migrations.rs — One-shot dev tool to apply pending migrations to the dev database.
// Usage: cargo run --bin run_migrations
// Run this after adding new migration files to bring the dev DB up to date
// so that sqlx::query! macros can validate against the new schema at compile time.

#[path = "../profile_migrations.rs"]
mod profile_migrations;

#[tokio::main]
async fn main() {
    let db_url = "sqlite://C:/Users/Doug/AppData/Roaming/com.trieross.more-ai/more_ai.db";
    println!("Connecting to: {db_url}");

    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect(db_url)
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
