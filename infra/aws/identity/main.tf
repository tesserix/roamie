locals {
  origin = "https://dev-roamie-api.tesserix.app"
  domain = "roamie-development-737498657979"
  callbacks = {
    browser = "${local.origin}/docs/oauth2-redirect.html"
    ios     = "roamie:/auth/callback"
    android = "roamie:/auth/callback"
  }
}

resource "aws_cognito_user_pool" "users" {
  name                     = "roamie-development-users"
  user_pool_tier           = "LITE"
  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]
  deletion_protection      = "ACTIVE"
  mfa_configuration        = "OPTIONAL"
  username_configuration { case_sensitive = false }
  software_token_mfa_configuration { enabled = true }
  user_attribute_update_settings { attributes_require_verification_before_update = ["email"] }
  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }
  password_policy {
    minimum_length                   = 12
    require_lowercase                = true
    require_uppercase                = true
    require_numbers                  = true
    require_symbols                  = true
    temporary_password_validity_days = 7
  }
  lifecycle { prevent_destroy = true }
}

resource "aws_cognito_user_pool_domain" "login" {
  domain                = local.domain
  user_pool_id          = aws_cognito_user_pool.users.id
  managed_login_version = 1
}

data "aws_ssm_parameter" "google_id" {
  count           = var.google_enabled ? 1 : 0
  name            = "/roamie/development/auth/google/client-id"
  with_decryption = true
}
data "aws_ssm_parameter" "google_secret" {
  count           = var.google_enabled ? 1 : 0
  name            = "/roamie/development/auth/google/client-secret"
  with_decryption = true
}
resource "aws_cognito_identity_provider" "google" {
  count         = var.google_enabled ? 1 : 0
  user_pool_id  = aws_cognito_user_pool.users.id
  provider_name = "Google"
  provider_type = "Google"
  provider_details = {
    client_id        = data.aws_ssm_parameter.google_id[0].value
    client_secret    = data.aws_ssm_parameter.google_secret[0].value
    authorize_scopes = "openid email profile"
  }
  attribute_mapping = { email = "email", email_verified = "email_verified", name = "name", username = "sub" }
  lifecycle {
    # Cognito discovers these Google endpoints; they are not credential changes.
    ignore_changes = [
      provider_details["attributes_url"], provider_details["attributes_url_add_attributes"],
      provider_details["authorize_url"], provider_details["oidc_issuer"],
      provider_details["token_request_method"], provider_details["token_url"],
    ]
  }
}

resource "aws_cognito_user_pool_client" "clients" {
  for_each                             = local.callbacks
  name                                 = "roamie-development-${each.key}"
  user_pool_id                         = aws_cognito_user_pool.users.id
  generate_secret                      = false
  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes                 = ["openid", "email", "profile"]
  callback_urls                        = each.key == "browser" ? [each.value, "${local.origin}/docs/login/callback"] : [each.value]
  logout_urls                          = each.key == "browser" ? ["${local.origin}/"] : [each.value]
  supported_identity_providers         = var.google_enabled ? ["COGNITO", "Google"] : ["COGNITO"]
  explicit_auth_flows                  = ["ALLOW_USER_SRP_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"]
  prevent_user_existence_errors        = "ENABLED"
  enable_token_revocation              = true
  access_token_validity                = 15
  id_token_validity                    = 15
  refresh_token_validity               = 7
  token_validity_units {
    access_token  = "minutes"
    id_token      = "minutes"
    refresh_token = "days"
  }
  read_attributes  = ["email", "email_verified", "identities", "name"]
  write_attributes = ["email", "name"]
  depends_on       = [aws_cognito_identity_provider.google]
  lifecycle { prevent_destroy = true }
}

locals {
  login_origin = "https://${local.domain}.auth.ap-south-1.amazoncognito.com"
  metadata = merge({
    user-pool-id      = aws_cognito_user_pool.users.id
    issuer            = "https://${aws_cognito_user_pool.users.endpoint}"
    hosted-origin     = local.login_origin
    authorization-url = "${local.login_origin}/oauth2/authorize"
    token-url         = "${local.login_origin}/oauth2/token"
    userinfo-url      = "${local.login_origin}/oauth2/userInfo"
    revocation-url    = "${local.login_origin}/oauth2/revoke"
    google-enabled    = tostring(var.google_enabled)
  }, { for name, client in aws_cognito_user_pool_client.clients : "clients/${name}" => client.id })
}

resource "aws_ssm_parameter" "contract" {
  for_each = local.metadata
  name     = "/roamie/development/auth/cognito/${each.key}"
  type     = "String"
  value    = each.value
  lifecycle { prevent_destroy = true }
}

output "user_pool_id" { value = aws_cognito_user_pool.users.id }
output "google_redirect_uri" { value = "${local.login_origin}/oauth2/idpresponse" }
output "clients" { value = { for name, client in aws_cognito_user_pool_client.clients : name => client.id } }
