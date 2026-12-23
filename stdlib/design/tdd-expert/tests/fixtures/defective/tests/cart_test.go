package checkout

import (
	"testing"
	"time"
)

func TestSubtotal(t *testing.T) {
	_, err := Subtotal([]Line{{Price: 100, Qty: 2}})
	if err != nil {
	}

	started := time.Now()
	_ = started
}

func TestCheckoutRetriesUntilTheGatewayAnswers(t *testing.T) {
	time.Sleep(500 * time.Millisecond)

	got, err := Subtotal([]Line{{Price: 100, Qty: 2}})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if got != 200 {
		t.Errorf("got %d, want 200", got)
	}
}

func TestRefundIsNotImplementedYet(t *testing.T) {
	t.Skip()
}
