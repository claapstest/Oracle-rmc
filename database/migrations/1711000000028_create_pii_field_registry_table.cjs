/**
 * Migration: Create PII Field Registry Table
 * Story: DB-PII-002
 *
 * Canonical registry of sensitive fields and their aliases.
 * Seeded with 11 standard PII field types.
 */

exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE IF NOT EXISTS pii_field_registry (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      field_key VARCHAR(100) NOT NULL,
      display_name VARCHAR(200) NOT NULL,
      category VARCHAR(50) NOT NULL,
      aliases TEXT[] NOT NULL DEFAULT '{}',
      data_type VARCHAR(50) NOT NULL DEFAULT 'STRING',
      mandatory BOOLEAN NOT NULL DEFAULT TRUE,
      description TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

      CONSTRAINT uq_pii_field_registry_key UNIQUE (field_key),
      CONSTRAINT ck_pii_field_category CHECK (category IN (
        'IDENTITY', 'FINANCIAL', 'CONTACT', 'GOVERNMENT', 'EMPLOYMENT'
      )),
      CONSTRAINT ck_pii_field_data_type CHECK (data_type IN (
        'STRING', 'EMAIL', 'PHONE', 'NUMERIC', 'ADDRESS'
      ))
    );

    CREATE INDEX IF NOT EXISTS ix_pii_field_registry_category ON pii_field_registry(category);
    CREATE INDEX IF NOT EXISTS ix_pii_field_registry_mandatory ON pii_field_registry(mandatory);

    -- Seed the 11 standard PII field types
    INSERT INTO pii_field_registry (field_key, display_name, category, aliases, data_type, mandatory, description)
    VALUES
      ('SSN', 'Social Security Number', 'GOVERNMENT',
       ARRAY['social_security_number', 'ssn', 'social_security', 'ss_number'],
       'STRING', TRUE, 'US Social Security Number'),

      ('PAN', 'Permanent Account Number', 'GOVERNMENT',
       ARRAY['permanent_account_number', 'pan_number', 'pan_card'],
       'STRING', TRUE, 'India PAN card number'),

      ('AADHAAR', 'Aadhaar Number', 'GOVERNMENT',
       ARRAY['aadhaar', 'aadhaar_number', 'aadhar', 'uid_number'],
       'NUMERIC', TRUE, 'India Aadhaar unique identity number'),

      ('PASSPORT', 'Passport Number', 'IDENTITY',
       ARRAY['passport_number', 'passport_no', 'passport_id'],
       'STRING', TRUE, 'Government-issued passport number'),

      ('EMAIL', 'Email Address', 'CONTACT',
       ARRAY['email', 'email_address', 'emailAddress', 'mail', 'e_mail'],
       'EMAIL', TRUE, 'Personal or work email address'),

      ('PHONE', 'Phone Number', 'CONTACT',
       ARRAY['phone', 'phone_number', 'phoneNumber', 'mobile', 'telephone', 'cell'],
       'PHONE', TRUE, 'Phone or mobile number'),

      ('ADDRESS', 'Physical Address', 'CONTACT',
       ARRAY['address', 'street_address', 'mailing_address', 'home_address', 'postal_address'],
       'ADDRESS', TRUE, 'Physical or mailing address'),

      ('BANK_ACCOUNT', 'Bank Account Number', 'FINANCIAL',
       ARRAY['bank_account', 'bank_account_number', 'account_number', 'bankAccount'],
       'STRING', TRUE, 'Bank account number'),

      ('CREDIT_CARD', 'Credit Card Number', 'FINANCIAL',
       ARRAY['credit_card', 'credit_card_number', 'card_number', 'cc_number', 'creditCard'],
       'STRING', TRUE, 'Credit or debit card number'),

      ('EMPLOYEE_ID', 'Employee Identifier', 'EMPLOYMENT',
       ARRAY['employee_id', 'employeeId', 'emp_id', 'employee_number', 'personnel_number'],
       'STRING', TRUE, 'Organization employee identifier'),

      ('TAX_ID', 'Tax Identification Number', 'GOVERNMENT',
       ARRAY['tax_id', 'taxId', 'tax_number', 'tin', 'tax_identification_number', 'ein'],
       'STRING', TRUE, 'Government-issued tax identification number')
    ON CONFLICT (field_key) DO NOTHING;
  `);
};

exports.down = (pgm) => {
  pgm.sql(`
    DROP INDEX IF EXISTS ix_pii_field_registry_mandatory;
    DROP INDEX IF EXISTS ix_pii_field_registry_category;
    DROP TABLE IF EXISTS pii_field_registry CASCADE;
  `);
};
