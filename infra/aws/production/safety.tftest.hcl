mock_provider "aws" {
  mock_data "aws_ssm_parameter" {
    defaults = { value = "subnet-a,subnet-b" }
  }
}
run "reject_other_images" {
  command = plan
  variables { image = "public.ecr.aws/example:latest" }
  expect_failures = [var.image]
}
run "private_runtime" {
  assert {
    condition     = try(jsondecode(aws_lambda_function.api.environment[0].variables["SSM_PARAMETERS"]).PLACES_API_KEY, "") == "/roamie/production/places/api-key" && !contains(keys(aws_lambda_function.api.environment[0].variables), "PLACES_API_KEY") && contains(flatten([for grant in local.permissions.api : grant.Resource]), "arn:aws:ssm:ap-south-1:838547582458:parameter/roamie/production/places/api-key")
    error_message = "Only the production API should read its Places key at runtime."
  }
  assert {
    condition     = aws_apigatewayv2_route.api.route_key == "ANY /v1/{proxy+}" && contains(aws_apigatewayv2_route.api.authorization_scopes, "openid")
    error_message = "No anonymous health or configuration routes."
  }
  command = plan
  variables { image = "838547582458.dkr.ecr.ap-south-1.amazonaws.com/roamie-production-api@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }
  assert {
    condition     = aws_lambda_function.api.reserved_concurrent_executions == 2 && length(aws_lambda_function.api.vpc_config[0].subnet_ids) == 2 && aws_lambda_function.api.environment[0].variables["AUTH_ENABLED"] == "true" && !contains(keys(aws_lambda_function.api.environment[0].variables), "PGPASSWORD")
    error_message = "Bound connections and require private networking and authentication."
  }
  assert {
    condition     = aws_apigatewayv2_route.api.authorization_type == "JWT" && length(aws_apigatewayv2_domain_name.api) == 0 && length(aws_ecs_task_definition.job) == 2
    error_message = "Require Cognito, isolated database jobs and deferred domain cutover."
  }
}
run "bootstrap_repository_before_image_exists" {
  command = plan
  plan_options { target = [aws_ecr_repository.api] }
  assert {
    condition     = aws_ecr_repository.api.image_tag_mutability == "IMMUTABLE"
    error_message = "The first phase must create the repository without an image."
  }
}
run "reject_missing_runtime_digest" {
  command         = plan
  expect_failures = [aws_lambda_function.api, aws_ecs_task_definition.job]
}
