variables {
  embedding_image = "838547582458.dkr.ecr.ap-south-1.amazonaws.com/roamie-production-api@sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd"
}
mock_provider "aws" {
  mock_data "aws_ssm_parameter" {
    defaults = { value = "subnet-a,subnet-b" }
  }
}
# The mock provider cannot fetch the pre-existing routes during import.
override_resource {
  target = aws_apigatewayv2_route.store_page["HEAD /account-deletion"]
  values = { id = "18fqa8k" }
}
override_resource {
  target = aws_apigatewayv2_route.store_page["HEAD /privacy"]
  values = { id = "rozr2sm" }
}
run "reject_other_images" {
  command = plan
  variables { image = "public.ecr.aws/example:latest" }
  expect_failures = [var.image]
}
run "private_runtime" {
  assert {
    condition     = lookup(aws_lambda_function.api.environment[0].variables, "PHRASEBOOK_RECALL_MS", "") == "100"
    error_message = "Limit phrasebook lookups to 100 ms in the API."
  }
  assert {
    condition     = try(jsondecode(aws_lambda_function.api.environment[0].variables["SSM_PARAMETERS"]).PLACES_API_KEY, "") == "/roamie/production/places/api-key" && !contains(keys(aws_lambda_function.api.environment[0].variables), "PLACES_API_KEY") && contains(flatten([for grant in local.permissions.api : grant.Resource]), "arn:aws:ssm:ap-south-1:838547582458:parameter/roamie/production/places/api-key")
    error_message = "Only the production API should read its Places key at runtime."
  }
  assert {
    condition     = aws_apigatewayv2_route.api.route_key == "ANY /v1/{proxy+}" && contains(aws_apigatewayv2_route.api.authorization_scopes, "openid")
    error_message = "No anonymous health or configuration routes."
  }
  assert {
    condition = toset([for r in aws_apigatewayv2_route.store_page : r.route_key]) == toset([
      "GET /privacy", "HEAD /privacy", "GET /account-deletion", "HEAD /account-deletion"
    ]) && alltrue([for r in aws_apigatewayv2_route.store_page : r.authorization_type == "NONE"])
    error_message = "Allow anonymous GET and HEAD only on the two store policy pages."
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
  expect_failures = [aws_lambda_function.api, aws_lambda_function.admin, aws_ecs_task_definition.job]
}

run "api_release_does_not_revise_bootstrap_jobs" {
  command = plan
  variables {
    image = "838547582458.dkr.ecr.ap-south-1.amazonaws.com/roamie-production-api@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  }
  assert {
    condition     = aws_lambda_function.api.image_uri == var.image && jsondecode(aws_ecs_task_definition.job["init-db"].container_definitions)[0].image == "838547582458.dkr.ecr.ap-south-1.amazonaws.com/roamie-production-api@sha256:0c8f5c11fd38a887cb941c9fe4c714304b6cdc8ae3282be1a5bd133e2e4fbc3b" && jsondecode(aws_ecs_task_definition.job["migrate"].container_definitions)[0].image == "838547582458.dkr.ecr.ap-south-1.amazonaws.com/roamie-production-api@sha256:532efaa577583c8da7893ad2f4d4f3f9496b0949fb421b27337f49877854c0f4"
    error_message = "Keep initialization and migration on their independently reviewed images across API releases."
  }
}

run "private_postcards" {
  command = plan
  variables { image = "838547582458.dkr.ecr.ap-south-1.amazonaws.com/roamie-production-api@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }
  assert {
    condition     = aws_s3_bucket_public_access_block.cards.block_public_acls && aws_s3_bucket_public_access_block.cards.block_public_policy && aws_s3_bucket_public_access_block.cards.ignore_public_acls && aws_s3_bucket_public_access_block.cards.restrict_public_buckets && aws_lambda_function.api.environment[0].variables["POSTCARD_BUCKET"] == aws_s3_bucket.cards.bucket && one(aws_s3_bucket_lifecycle_configuration.cards.rule[0].expiration).days == 30
    error_message = "Postcards must be private and expire after 30 days."
  }
}

run "private_glossary" {
  command = plan
  variables { image = "838547582458.dkr.ecr.ap-south-1.amazonaws.com/roamie-production-api@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }
  assert {
    condition     = lookup(aws_lambda_function.api.environment[0].variables, "ROAMIE_GLOSSARY", "") == "enabled" && contains(flatten([for grant in local.permissions.api : grant.Resource]), "arn:aws:lambda:ap-south-1:838547582458:function:roamie-production-embeddings")
    error_message = "Only invoke the designated private embedding function."
  }
}

run "bounded_embedding_role" {
  command = plan
  variables { image = "838547582458.dkr.ecr.ap-south-1.amazonaws.com/roamie-production-api@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }
  assert {
    condition     = aws_lambda_function.embeddings.timeout == 90 && aws_lambda_function.embeddings.memory_size == 3008 && aws_lambda_function.embeddings.reserved_concurrent_executions == 2 && length(aws_lambda_function.embeddings.environment) == 0 && length(aws_lambda_function.embeddings.vpc_config) == 0 && can(regex("@sha256:[0-9a-f]{64}$", var.embedding_image))
    error_message = "Use a pinned model image with no database network or injected credentials."
  }
}

run "reject_mutable_encoder" {
  command = plan
  variables {
    image           = "838547582458.dkr.ecr.ap-south-1.amazonaws.com/roamie-production-api@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    embedding_image = "roamie:latest"
  }
  expect_failures = [var.embedding_image]
}

run "private_encoder_warmup" {
  command = plan
  variables { image = "838547582458.dkr.ecr.ap-south-1.amazonaws.com/roamie-production-api@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }
  assert {
    condition     = aws_lambda_function.embeddings.timeout == 90 && aws_cloudwatch_event_rule.warm.schedule_expression == "rate(5 minutes)" && jsondecode(aws_cloudwatch_event_target.warm.input).text == "train station" && aws_lambda_permission.warm.principal == "events.amazonaws.com"
    error_message = "Allow initialization to complete on a cold filesystem."
  }
}

run "console_admin_reads_behind_iam" {
  command = plan
  variables { image = "838547582458.dkr.ecr.ap-south-1.amazonaws.com/roamie-production-api@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }
  assert {
    condition     = aws_lambda_function_url.admin.authorization_type == "AWS_IAM" && toset([aws_lambda_permission.admin_url.principal, aws_lambda_permission.admin_invoke.principal]) == toset(["arn:aws:iam::916521377677:role/tesserix-platform-api"]) && aws_lambda_permission.admin_invoke.invoked_via_function_url
    error_message = "Only the platform API may reach the admin function, and only through its signed URL."
  }
  assert {
    condition     = aws_lambda_function.admin.environment[0].variables["PGUSER"] == "roamie_console" && jsondecode(aws_lambda_function.admin.environment[0].variables["SSM_PARAMETERS"]) == { PGPASSWORD = "/roamie/production/db/console-password" } && aws_lambda_function.admin.environment[0].variables["AI_ENABLED"] == "false" && aws_lambda_function.admin.reserved_concurrent_executions == 1 && aws_lambda_function.admin.image_config[0].command == tolist(["admin"])
    error_message = "The admin function reads as the console role, holds no AI access and takes one connection pool."
  }
  assert {
    condition     = toset(flatten([for grant in local.permissions.admin : grant.Resource if contains(grant.Action, "ssm:GetParameter")])) == toset(["arn:aws:ssm:ap-south-1:838547582458:parameter/roamie/production/db/console-password"]) && !anytrue([for grant in local.permissions.admin : contains(grant.Action, "sts:AssumeRole")])
    error_message = "The admin role reads only its own database password."
  }
}

run "photo_ocr_is_private_and_optional" {
  command = plan
  variables {
    image     = "838547582458.dkr.ecr.ap-south-1.amazonaws.com/roamie-production-api@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    ocr_image = "838547582458.dkr.ecr.ap-south-1.amazonaws.com/roamie-production-api@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  }
  assert {
    condition     = aws_lambda_function.photo[0].timeout == 12 && aws_s3_bucket_public_access_block.photo[0].restrict_public_buckets && one(aws_s3_bucket_lifecycle_configuration.photo[0].rule[0].expiration).days == 1 && aws_lambda_function.api.environment[0].variables["ROAMIE_PHOTO_OCR"] == "enabled"
    error_message = "Private OCR needs a bounded deadline and private expiring cache."
  }
}

run "private_photo_operations" {
  command = plan
  variables {
    image     = "838547582458.dkr.ecr.ap-south-1.amazonaws.com/roamie-production-api@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    ocr_image = "838547582458.dkr.ecr.ap-south-1.amazonaws.com/roamie-production-api@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  }
  assert {
    condition     = length(aws_cloudwatch_metric_alarm.photo) == 3 && aws_lambda_permission.photo_smoke[0].principal == "arn:aws:iam::838547582458:role/roamie-production-deploy" && aws_lambda_permission.photo_smoke[0].action == "lambda:InvokeFunction"
    error_message = "Limit hosted smoke tests to the production role and monitor errors, saturation and duration."
  }
}
