// Preserve the shipped SQLx identity of 0031 after a comment-only edit.
// Only the exact reviewed replacement may use the original checksum.
// SQLx still checks every applied migration and writes its own ledger.
const REVIEWED: &str = "428fdccc94744bd097fab9f57164f99ce228d884f48b647f1ca57488369b448c1bc661e13584f63c308088e160da2cbc";
const SHIPPED: &str = "149efb137a48c23a7d40ad23ff17922a3af9baaf1403f2017c1e99b51c2a1c8738b2980ecc901f815d98fb189d72bfad";

pub(crate) fn migrator() -> sqlx::migrate::Migrator {
    let mut runner = sqlx::migrate!("./migrations");
    let index = runner
        .migrations
        .iter()
        .position(|m| m.version == 31 && hex::encode(m.checksum.as_ref()) == REVIEWED);
    if let Some(i) = index {
        runner.migrations.to_mut()[i].checksum =
            hex::decode(SHIPPED).expect("valid shipped checksum").into();
    }
    runner
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn preserves_shipped_identity_and_rejects_mismatches() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        migrator().run(&pool).await.unwrap();
        let checksum: Vec<u8> =
            sqlx::query_scalar("SELECT checksum FROM _sqlx_migrations WHERE version = 31")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(hex::encode(checksum), SHIPPED);
        migrator().run(&pool).await.unwrap();
        sqlx::query("UPDATE _sqlx_migrations SET checksum = zeroblob(48) WHERE version = 31")
            .execute(&pool)
            .await
            .unwrap();
        assert!(matches!(
            migrator().run(&pool).await,
            Err(sqlx::migrate::MigrateError::VersionMismatch(31))
        ));
    }
}
