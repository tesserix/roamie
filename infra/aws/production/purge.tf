# Erases accounts whose 30 days have passed; the API handles the event at POST /events.
resource "aws_cloudwatch_event_rule" "purge" {
  name                = "roamie-production-account-purge"
  schedule_expression = "rate(6 hours)"
}
resource "aws_lambda_permission" "purge" {
  statement_id   = "AllowRoamieAccountPurge"
  action         = "lambda:InvokeFunction"
  function_name  = aws_lambda_function.api.function_name
  principal      = "events.amazonaws.com"
  source_arn     = aws_cloudwatch_event_rule.purge.arn
  source_account = "838547582458"
}
resource "aws_cloudwatch_event_target" "purge" {
  rule       = aws_cloudwatch_event_rule.purge.name
  target_id  = "scheduled-account-erasure"
  arn        = aws_lambda_function.api.arn
  input      = jsonencode({ source = "roamie.account-purge" })
  depends_on = [aws_lambda_permission.purge]
}
