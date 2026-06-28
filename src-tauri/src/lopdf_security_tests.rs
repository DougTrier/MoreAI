fn pdf_with_catalog_payload(payload: &str) -> Vec<u8> {
    let header = "%PDF-1.4\n";
    let catalog = format!(
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /X {} >>\nendobj\n",
        payload
    );
    let pages = "2 0 obj\n<< /Type /Pages /Count 0 >>\nendobj\n";

    let catalog_offset = header.len();
    let pages_offset = catalog_offset + catalog.len();
    let xref_offset = pages_offset + pages.len();

    format!(
        "{header}{catalog}{pages}xref\n0 3\n0000000000 65535 f \n{catalog_offset:010} 00000 n \n{pages_offset:010} 00000 n \ntrailer\n<< /Size 3 /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n",
    )
    .into_bytes()
}

#[test]
fn lopdf_rejects_deeply_nested_direct_objects() {
    let shallow_payload = format!("{}{}", "[".repeat(4), "]".repeat(4));
    let shallow_pdf = pdf_with_catalog_payload(&shallow_payload);
    let shallow_document = lopdf::Document::load_mem(&shallow_pdf)
        .unwrap_or_else(|error| panic!("shallow nested PDF should remain readable: {error}"));
    assert!(
        shallow_document.get_object((1, 0)).is_ok(),
        "shallow catalog object should be loaded"
    );

    let deep_payload = format!("{}{}", "[".repeat(150), "]".repeat(150));
    let deep_pdf = pdf_with_catalog_payload(&deep_payload);
    let deep_document = lopdf::Document::load_mem(&deep_pdf)
        .expect("deeply nested PDF should fail the object, not abort the process");
    assert!(
        deep_document.get_object((1, 0)).is_err(),
        "deeply nested PDF object should be rejected before recursive parsing can overflow the stack"
    );
}
