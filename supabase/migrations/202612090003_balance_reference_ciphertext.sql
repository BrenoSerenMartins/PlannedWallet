ALTER TABLE wallet.financial_accounts DROP CONSTRAINT balance_basis_shape;
ALTER TABLE wallet.financial_accounts ADD CONSTRAINT balance_basis_shape CHECK (
  jsonb_typeof(balance_basis)='object'
  AND balance_basis ? 'kind'
  AND balance_basis->>'kind' IN ('unknown','legacy','statement','manual')
  AND CASE WHEN balance_basis->>'kind' IN ('statement','manual') THEN
    balance_basis ?& ARRAY['referenceDate','originId']
    AND jsonb_typeof(balance_basis->'referenceDate')='string'
    AND CASE WHEN balance_basis ? 'referenceBalanceCiphertext' THEN
      NOT (balance_basis ? 'referenceBalance')
      AND opening_balance_ciphertext IS NOT NULL
      AND jsonb_typeof(balance_basis->'referenceBalanceCiphertext')='object'
    ELSE
      balance_basis ? 'referenceBalance'
      AND jsonb_typeof(balance_basis->'referenceBalance')='number'
      AND (balance_basis->>'referenceBalance')::numeric BETWEEN -9007199254740991 AND 9007199254740991
      AND trunc((balance_basis->>'referenceBalance')::numeric)=(balance_basis->>'referenceBalance')::numeric
    END
  ELSE NOT (balance_basis ? 'referenceBalanceCiphertext')
  END
);
