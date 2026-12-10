CREATE TRIGGER protect_investment_holding_amounts
BEFORE INSERT OR UPDATE OF capital_minor, market_minor, amounts_ciphertext ON wallet.investment_holdings
FOR EACH ROW EXECUTE FUNCTION wallet.require_protected_financial_write('amounts_ciphertext');

CREATE TRIGGER protect_investment_event_amounts
BEFORE INSERT OR UPDATE OF amount_minor, capital_removed_minor, amounts_ciphertext ON wallet.investment_events
FOR EACH ROW EXECUTE FUNCTION wallet.require_protected_financial_write('amounts_ciphertext');

CREATE TRIGGER protect_investment_event_before_state
BEFORE INSERT OR UPDATE OF before_state, before_state_ciphertext ON wallet.investment_events
FOR EACH ROW EXECUTE FUNCTION wallet.require_protected_financial_write('before_state_ciphertext');

CREATE TRIGGER protect_investment_event_details
BEFORE INSERT OR UPDATE OF details, details_ciphertext ON wallet.investment_events
FOR EACH ROW EXECUTE FUNCTION wallet.require_protected_financial_write('details_ciphertext');

CREATE TRIGGER protect_wealth_item_amount
BEFORE INSERT OR UPDATE OF value_minor, amounts_ciphertext ON wallet.wealth_items
FOR EACH ROW EXECUTE FUNCTION wallet.require_protected_financial_write('amounts_ciphertext');

CREATE TRIGGER protect_wealth_history_data
BEFORE INSERT OR UPDATE OF data, data_ciphertext ON wallet.wealth_history
FOR EACH ROW EXECUTE FUNCTION wallet.require_protected_financial_write('data_ciphertext');
