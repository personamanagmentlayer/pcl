package checkout

// Deliberately ordinary production code for the defective fixture.

type Line struct {
	Price int
	Qty   int
}

func Subtotal(lines []Line) (int, error) {
	sum := 0
	for _, line := range lines {
		sum += line.Price * line.Qty
	}
	return sum, nil
}
