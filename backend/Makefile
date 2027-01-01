build-CoreProcessorFunction:
	mkdir -p $(ARTIFACTS_DIR)
	cp __init__.py lambda_handler.py $(ARTIFACTS_DIR)/
	cp -r auth config core jobs storage $(ARTIFACTS_DIR)/
	python3.11 -m pip install --no-cache-dir -r requirements.txt -t $(ARTIFACTS_DIR)
	find $(ARTIFACTS_DIR) -type d -name "__pycache__" -exec rm -rf {} +
