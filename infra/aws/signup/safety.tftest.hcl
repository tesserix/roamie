mock_provider "aws" {
  mock_data "aws_ssm_parameter" { defaults = { value = "subnet-a,subnet-b" } }
}
run "private_signup_worker" {
  command = plan
  assert {
    condition     = aws_lambda_function.notices.reserved_concurrent_executions == 1 && length(aws_lambda_function.notices.vpc_config[0].subnet_ids) == 2 && aws_cloudwatch_log_group.notices.retention_in_days == 7
    error_message = "Use one private worker with short metadata retention."
  }
  assert {
    condition     = aws_cloudwatch_event_rule.poll.schedule_expression == "rate(5 minutes)" && aws_lambda_permission.schedule.principal == "events.amazonaws.com"
    error_message = "Use a private schedule."
  }
}
