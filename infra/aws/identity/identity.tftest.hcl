mock_provider "aws" {
  mock_data "aws_ssm_parameter" { defaults = { type = "SecureString", value = "synthetic-google-credential" } }
  mock_data "aws_caller_identity" { defaults = { account_id = "737498657979" } }
}

run "dedicated_minimum_cost_dev_identity" {
  command = plan
  assert {
    condition     = aws_cognito_user_pool.users.name == "roamie-development-users" && aws_cognito_user_pool.users.user_pool_tier == "LITE"
    error_message = "Roamie must own a separate minimum-tier dev user pool."
  }
  assert {
    condition     = aws_cognito_user_pool.users.deletion_protection == "ACTIVE"
    error_message = "Runtime rebuilds must not delete customer identity."
  }
  assert {
    condition     = alltrue([for client in aws_cognito_user_pool_client.clients : !client.generate_secret && toset(client.allowed_oauth_flows) == toset(["code"])])
    error_message = "Public browser/mobile clients must use code grants without a client secret."
  }
  assert {
    condition     = toset(aws_cognito_user_pool_client.clients["browser"].callback_urls) == toset(["https://dev-roamie-api.tesserix.app/docs/oauth2-redirect.html", "https://dev-roamie-api.tesserix.app/docs/login/callback"])
    error_message = "Browser authorization must return only to the exact dev Swagger and protected-login callbacks."
  }
  assert {
    condition     = length(aws_cognito_identity_provider.google) == 1 && alltrue([for c in aws_cognito_user_pool_client.clients : contains(c.supported_identity_providers, "Google")])
    error_message = "All dedicated public clients must use the registered Google provider."
  }
}

run "refuse_another_account" {
  command = plan
  override_data {
    target = data.aws_caller_identity.current
    values = { account_id = "838547582458" }
  }
  expect_failures = [data.aws_caller_identity.current]
}
